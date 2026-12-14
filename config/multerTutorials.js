const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const {
  LIMITS, resolveMime, isVideoMime, isPdfMime, isImageMime
} = require('../utils/tutorialMedia');

// Videotutoriales: los videos pueden pesar cientos de MB, así que se guardan
// primero en una carpeta temporal del disco (no en memoria) y el controlador
// los sube al almacenamiento S3 por stream. Los temporales se borran siempre.
const TMP_DIR = path.join(os.tmpdir(), 'alo-tutorials');

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdir(TMP_DIR, { recursive: true }, (err) => cb(err, TMP_DIR));
  },
  filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}`)
});

// Campo "media": video o PDF del contenido · campo "cover": portada
const fileFilter = (req, file, cb) => {
  const mime = resolveMime(file);
  if (file.fieldname === 'cover') {
    return isImageMime(mime)
      ? cb(null, true)
      : cb(new Error('La portada debe ser una imagen JPG, PNG, WEBP o GIF.'), false);
  }
  if (file.fieldname === 'media') {
    return isVideoMime(mime) || isPdfMime(mime)
      ? cb(null, true)
      : cb(new Error('Formato no permitido. Sube un video MP4, WEBM o MOV, o un documento PDF.'), false);
  }
  return cb(new Error(`Campo de archivo no esperado: ${file.fieldname}`), false);
};

const uploadTutorialFiles = multer({
  storage,
  fileFilter,
  // El límite por archivo es el del video; PDF y portada se validan en el controlador
  limits: { fileSize: LIMITS.video, files: 2 }
}).fields([
  { name: 'media', maxCount: 1 },
  { name: 'cover', maxCount: 1 }
]);

/** Borra los temporales de una solicitud (aunque haya fallado a mitad) */
const cleanupTutorialFiles = async (req) => {
  const files = Object.values(req.files || {}).flat();
  await Promise.all(files.map((f) => fs.promises.unlink(f.path).catch(() => {})));
};

module.exports = { uploadTutorialFiles, cleanupTutorialFiles };
