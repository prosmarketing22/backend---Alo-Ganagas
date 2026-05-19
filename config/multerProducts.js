const multer = require('multer');

// Almacenamiento en memoria (se sube a S3 en el controller)
const storage = multer.memoryStorage();

// Filtro de tipos de archivo permitidos (solo imágenes)
const fileFilter = (req, file, cb) => {
  const allowedMimeTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp'
  ];

  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Tipo de archivo no permitido. Solo se aceptan imágenes (JPG, JPEG, PNG, GIF, WEBP)'), false);
  }
};

const uploadProduct = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB máximo
  }
});

module.exports = uploadProduct;
