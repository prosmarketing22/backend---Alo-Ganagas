const path = require('path');
const crypto = require('crypto');
const s3Service = require('../services/s3Service');
const { SUPPLIER_PAYMENT_METHODS } = require('./purchaseConstants');

/**
 * Comprobantes de los pagos a proveedores (captura de Yape/Plin, voucher de transferencia o
 * depósito, foto del cheque). Se guardan en S3 bajo purchase_vouchers/ y en la BD queda la ruta
 * pública "/uploads/…" en purchase_payments.voucher_path, igual que los demás comprobantes.
 *
 * Campos del formulario:
 *  - voucher_<METODO>  comprobante de esa parte del pago (un método o cada parte de un pago mixto)
 *  - voucher           comprobante de un pago de un solo método (adjuntarlo después)
 */

const MAX_VOUCHER_BYTES = 10 * 1024 * 1024;
const MAX_VOUCHER_FILES = 8;

const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf'
};
const EXTENSION_MIMES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf'
};

/** Tipo real del archivo: por su MIME o, si el celular lo manda sin tipo, por la extensión. */
const resolveFileType = (file) => {
  const mime = String(file.mimetype || '').toLowerCase();
  if (MIME_EXTENSIONS[mime]) {
    return { mime: mime === 'image/jpg' ? 'image/jpeg' : mime, ext: MIME_EXTENSIONS[mime] };
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  if ((!mime || mime === 'application/octet-stream') && EXTENSION_MIMES[ext]) {
    return { mime: EXTENSION_MIMES[ext], ext: ext === '.jpeg' ? '.jpg' : ext };
  }
  return null;
};

const voucherFileFilter = (req, file, cb) => {
  if (resolveFileType(file)) return cb(null, true);
  const error = new Error('El comprobante debe ser una imagen (JPG, PNG, WEBP) o un PDF');
  error.status = 400;
  return cb(error, false);
};

/** "voucher" → '*' (pago de un solo método); "voucher_YAPE" → 'YAPE'; otro campo → null. */
const methodFromField = (fieldname) => {
  const field = String(fieldname || '');
  if (field === 'voucher') return '*';
  const match = /^voucher_([a-z_]+)$/i.exec(field);
  const method = match ? match[1].toUpperCase() : null;
  return method && SUPPLIER_PAYMENT_METHODS[method] ? method : null;
};

const removeVouchers = async (paths = []) => {
  const keys = [...new Set(paths.filter(Boolean))].map(p => s3Service.pathToKey(p)).filter(Boolean);
  await Promise.all(keys.map(key => s3Service.deleteFile(key)));
};

/**
 * Sube los comprobantes del request a S3.
 * @param {Array} files   req.files de multer
 * @param {string} prefix Contexto para el nombre del archivo (compra_12, proveedor_3, pago_40…)
 * @returns {Promise<Object>} { METODO | '*': '/uploads/purchase_vouchers/…' }
 */
const uploadVouchers = async (files = [], prefix = 'pago') => {
  const paths = {};
  try {
    for (const file of files || []) {
      const method = methodFromField(file.fieldname);
      const type = resolveFileType(file);
      if (!method || !type || paths[method]) continue;
      const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const key = `purchase_vouchers/${prefix}_${method === '*' ? 'comprobante' : method.toLowerCase()}_${suffix}${type.ext}`;
      await s3Service.uploadFile(key, file.buffer, type.mime);
      paths[method] = `/uploads/${key}`;
    }
  } catch (error) {
    await removeVouchers(Object.values(paths));
    throw error;
  }
  return paths;
};

/**
 * Sube los comprobantes y ejecuta la operación con sus rutas; si la operación falla
 * (validación, saldo, etc.) borra lo subido para no dejar archivos huérfanos en S3.
 */
const withUploadedVouchers = async (files, prefix, run) => {
  const paths = await uploadVouchers(files, prefix);
  try {
    return await run(paths);
  } catch (error) {
    await removeVouchers(Object.values(paths));
    throw error;
  }
};

/** Comprobante de una parte del pago: el de su método o, si el pago es de un solo método, el genérico. */
const voucherForMethod = (paths, method, singleMethod) => (
  (paths && (paths[method] || (singleMethod ? paths['*'] : null))) || null
);

module.exports = {
  MAX_VOUCHER_BYTES,
  MAX_VOUCHER_FILES,
  voucherFileFilter,
  uploadVouchers,
  withUploadedVouchers,
  removeVouchers,
  voucherForMethod
};
