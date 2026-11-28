const s3Service = require('../services/s3Service');

// ============================================================
// ARCHIVOS OSINERGMIN (S3)
// Compartido por el portal del cliente (solo publicados) y la gestión de
// documentos de Gerencia (publicados y ocultos).
// ============================================================

/**
 * Key S3 de un archivo OSINERGMIN.
 * Maneja tanto keys S3 nuevas como paths absolutos antiguos.
 */
const resolveOsinergminS3Key = (storedPath) => {
  const key = s3Service.pathToKey(storedPath);
  // Si el key no empieza con OSINERGMIN/, extraer solo el filename y ponerle el prefijo
  if (key && !key.startsWith('OSINERGMIN/')) {
    const fileName = key.split('/').pop();
    return `OSINERGMIN/${fileName}`;
  }
  return key;
};

/**
 * Content-Disposition seguro para nombres con tildes o caracteres especiales:
 * filename* (UTF-8) primero y un nombre ASCII de respaldo.
 */
const contentDisposition = (type, fileName = 'documento') => {
  const ascii = String(fileName)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');
  return `${type}; filename*=UTF-8''${encodeURIComponent(fileName)}; filename="${ascii}"`;
};

/**
 * Envía el archivo de un documento desde S3.
 * @param {object} res - respuesta de Express
 * @param {{ file_path: string, file_name: string, file_type: string }} document
 * @param {'inline'|'attachment'} disposition
 */
const streamOsinergminFile = async (res, document, disposition = 'inline') => {
  const s3Key = resolveOsinergminS3Key(document.file_path);
  if (!s3Key) {
    return res.status(404).json({ success: false, message: 'Archivo no encontrado en el servidor' });
  }
  try {
    const s3Response = await s3Service.getFile(s3Key);
    res.setHeader('Content-Type', document.file_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(disposition, document.file_name));
    s3Response.Body.pipe(res);
  } catch (error) {
    if (error.name === 'NoSuchKey') {
      return res.status(404).json({ success: false, message: 'Archivo no encontrado en el servidor' });
    }
    throw error;
  }
};

module.exports = {
  resolveOsinergminS3Key,
  contentDisposition,
  streamOsinergminFile
};
