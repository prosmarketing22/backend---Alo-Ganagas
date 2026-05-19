const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { s3Client, S3_BUCKET } = require('../config/s3');

/**
 * Subir archivo a S3
 * @param {string} key - Ruta/key en S3 (ej: "product_images/product_123.jpg")
 * @param {Buffer} buffer - Contenido del archivo
 * @param {string} contentType - MIME type (ej: "image/jpeg")
 */
const uploadFile = async (key, buffer, contentType) => {
  await s3Client.send(new PutObjectCommand({
    Bucket: S3_BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType,
  }));
  return key;
};

/**
 * Obtener archivo de S3 (retorna el objeto con Body como stream)
 * @param {string} key - Ruta/key en S3
 */
const getFile = async (key) => {
  const response = await s3Client.send(new GetObjectCommand({
    Bucket: S3_BUCKET,
    Key: key,
  }));
  return response;
};

/**
 * Eliminar archivo de S3
 * @param {string} key - Ruta/key en S3
 */
const deleteFile = async (key) => {
  try {
    await s3Client.send(new DeleteObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
    }));
  } catch (error) {
    console.error(`Error eliminando ${key} de S3:`, error.message);
  }
};

/**
 * Verificar si un archivo existe en S3
 * @param {string} key - Ruta/key en S3
 */
const fileExists = async (key) => {
  try {
    await s3Client.send(new HeadObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
    }));
    return true;
  } catch {
    return false;
  }
};

/**
 * Extraer la key S3 de una ruta almacenada en BD.
 * Maneja formatos: "/uploads/subdir/file", "subdir/file", paths absolutos Windows
 * @param {string} storedPath - Ruta almacenada en la BD
 */
const pathToKey = (storedPath) => {
  if (!storedPath) return null;
  // Normalizar separadores Windows
  let normalized = storedPath.replace(/\\/g, '/');
  // Si es un path absoluto (C:/...), extraer lo que viene despues de /uploads/
  const uploadsIdx = normalized.indexOf('/uploads/');
  if (uploadsIdx !== -1) {
    return normalized.substring(uploadsIdx + '/uploads/'.length);
  }
  // Si empieza con /uploads/, quitar ese prefijo
  if (normalized.startsWith('/uploads/')) {
    return normalized.substring('/uploads/'.length);
  }
  // Si empieza con uploads/, quitar ese prefijo
  if (normalized.startsWith('uploads/')) {
    return normalized.substring('uploads/'.length);
  }
  // Ya es una key limpia (ej: "product_images/file.jpg")
  return normalized;
};

module.exports = {
  uploadFile,
  getFile,
  deleteFile,
  fileExists,
  pathToKey,
};
