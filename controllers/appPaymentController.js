const crypto = require('crypto');
const path = require('path');
const appPaymentModel = require('../models/appPaymentModel');
const notifier = require('../services/appPaymentNotifier');
const s3Service = require('../services/s3Service');

const handleError = (res, error, fallback) => {
  const status = error.status || 500;
  if (status >= 500) console.error(`[app-payments] ${fallback}:`, error);
  res.status(status).json({
    success: false,
    message: status >= 500 ? fallback : error.message
  });
};

const parseId = (value) => {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const requireCustomerId = async (req) => {
  const customerId = await appPaymentModel.getCustomerIdByUser(req.user?.id);
  if (!customerId) throw Object.assign(new Error('Cliente no encontrado'), { status: 404 });
  return customerId;
};

const EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf'
};
const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.pdf'];

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.pdf': 'application/pdf'
};

/** Sube el comprobante a S3 y devuelve ruta + huella (para detectar capturas repetidas) */
const uploadVoucher = async (file, keyPrefix) => {
  const mime = (file.mimetype || '').toLowerCase();
  let ext = path.extname(file.originalname || '').toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) ext = EXT_BY_MIME[mime] || '';
  if (!ext) {
    throw Object.assign(new Error('El comprobante debe ser una imagen (JPG, PNG) o un PDF.'), { status: 400 });
  }
  const contentType = EXT_BY_MIME[mime] ? mime : MIME_BY_EXT[ext];
  const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const random = crypto.randomBytes(6).toString('hex');
  const key = `pagos_app/${keyPrefix}-${Date.now()}-${random}${ext}`;
  await s3Service.uploadFile(key, file.buffer, contentType);
  return { voucher_path: `/uploads/${key}`, voucher_sha256: sha256 };
};

// ============================================================
// CLIENTE
// ============================================================

const clientOptions = async (req, res) => {
  try {
    const data = await appPaymentModel.getClientOptions();
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener los métodos de pago');
  }
};

const clientOrderPayment = async (req, res) => {
  try {
    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ success: false, message: 'Pedido inválido' });
    const customerId = await requireCustomerId(req);
    const data = await appPaymentModel.getClientOrderPayment(orderId, customerId);
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener el pago del pedido');
  }
};

const clientStart = async (req, res) => {
  try {
    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ success: false, message: 'Pedido inválido' });
    const customerId = await requireCustomerId(req);
    const payment = await appPaymentModel.startPayment(orderId, customerId, req.body || {}, req.user.id);
    res.json({ success: true, data: payment });
  } catch (error) {
    handleError(res, error, 'Error al iniciar el pago');
  }
};

const clientSubmit = async (req, res) => {
  try {
    const paymentId = parseId(req.params.id);
    if (!paymentId) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const customerId = await requireCustomerId(req);

    // Validar antes de subir el archivo para no dejar comprobantes huérfanos
    await appPaymentModel.assertSubmittable(paymentId, customerId);

    const body = req.body || {};
    const data = {
      operation_number: body.operation_number,
      payer_name: body.payer_name,
      customer_note: body.customer_note,
      bank_account_id: body.bank_account_id
    };
    if (req.file) Object.assign(data, await uploadVoucher(req.file, `pago-${paymentId}`));

    const { payment, order, previousStatus } = await appPaymentModel.submitPayment(paymentId, customerId, data, req.user.id);
    notifier.notifyManagersSubmitted({ ...payment, customer_id: customerId }, order, previousStatus === 'OBSERVADO');

    res.json({
      success: true,
      data: payment,
      message: 'Recibimos tu pago. Gerencia verificará el ingreso y te avisaremos.'
    });
  } catch (error) {
    handleError(res, error, 'Error al enviar el pago');
  }
};

/**
 * "Pagar ahora" en un solo paso: método + captura y/o N° de operación.
 * Lo usa el flujo de Hacer Pedido (al confirmar) y la pantalla "Pagar mi pedido".
 */
const clientPay = async (req, res) => {
  try {
    const orderId = parseId(req.params.orderId);
    if (!orderId) return res.status(400).json({ success: false, message: 'Pedido inválido' });
    const customerId = await requireCustomerId(req);
    const body = req.body || {};

    // Validar antes de subir el archivo para no dejar comprobantes huérfanos
    const method = await appPaymentModel.assertCanPayNow(orderId, customerId, body.payment_method, body.bank_account_id);

    const data = {
      payment_method: method,
      operation_number: body.operation_number,
      payer_name: body.payer_name,
      customer_note: body.customer_note,
      bank_account_id: body.bank_account_id
    };
    if (req.file) Object.assign(data, await uploadVoucher(req.file, `pedido-${orderId}`));

    const { payment, order, previousStatus } = await appPaymentModel.payNow(orderId, customerId, data, req.user.id);
    notifier.notifyManagersSubmitted({ ...payment, customer_id: customerId }, order, previousStatus === 'OBSERVADO');

    res.json({
      success: true,
      data: payment,
      message: 'Recibimos tu pago. Gerencia verificará el ingreso y te avisaremos.'
    });
  } catch (error) {
    handleError(res, error, 'Error al enviar el pago');
  }
};

const clientCancel = async (req, res) => {
  try {
    const paymentId = parseId(req.params.id);
    if (!paymentId) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const customerId = await requireCustomerId(req);
    const payment = await appPaymentModel.cancelByClient(paymentId, customerId, req.user.id);
    notifier.broadcastToManagers(payment);
    res.json({ success: true, data: payment, message: 'Cancelaste el pago desde la App. Puedes pagar al recibir tu pedido.' });
  } catch (error) {
    handleError(res, error, 'Error al cancelar el pago');
  }
};

// ============================================================
// GERENCIA
// ============================================================

const getSettings = async (req, res) => {
  try {
    const data = await appPaymentModel.getAdminSettings();
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener la configuración del pago en la App');
  }
};

const updateSettings = async (req, res) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'El campo enabled debe ser verdadero o falso' });
    }
    await appPaymentModel.setEnabled(req.body.enabled, req.user.id);
    const data = await appPaymentModel.getAdminSettings();
    res.json({
      success: true,
      data,
      message: req.body.enabled ? 'Pago en la App del cliente activado' : 'Pago en la App del cliente desactivado'
    });
  } catch (error) {
    handleError(res, error, 'Error al guardar la configuración del pago en la App');
  }
};

const updateMethod = async (req, res) => {
  try {
    const configId = parseId(req.params.configId);
    if (!configId) return res.status(400).json({ success: false, message: 'Método inválido' });
    if (typeof req.body?.app_enabled !== 'boolean') {
      return res.status(400).json({ success: false, message: 'El campo app_enabled debe ser verdadero o falso' });
    }
    await appPaymentModel.setMethodAppEnabled(configId, req.body.app_enabled, req.user.id);
    const data = await appPaymentModel.getAdminSettings();
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al actualizar el método de pago');
  }
};

const list = async (req, res) => {
  try {
    const result = await appPaymentModel.list(req.query);
    res.json({ success: true, ...result });
  } catch (error) {
    handleError(res, error, 'Error al obtener el registro de pagos');
  }
};

const stats = async (req, res) => {
  try {
    const data = await appPaymentModel.stats(req.query);
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener el resumen de pagos');
  }
};

const pendingCount = async (req, res) => {
  try {
    const total = await appPaymentModel.countPendingReview();
    res.json({ success: true, data: { total } });
  } catch (error) {
    handleError(res, error, 'Error al contar los pagos por verificar');
  }
};

const getById = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const data = await appPaymentModel.getById(id);
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, error, 'Error al obtener el pago');
  }
};

const confirm = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const { payment, order } = await appPaymentModel.confirm(id, req.body || {}, req.user.id);
    notifier.notifyCustomerReviewed(payment, order, 'CONFIRMADO');
    notifier.notifyDeliverer(payment, order, 'CONFIRMADO');
    notifier.broadcastToManagers(payment);
    const data = await appPaymentModel.getById(id);
    res.json({ success: true, data, message: `Pago ${data.code} confirmado. El pedido ${order.order_number} figura como pagado.` });
  } catch (error) {
    handleError(res, error, 'Error al confirmar el pago');
  }
};

const observe = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const { payment, order, previousStatus } = await appPaymentModel.observe(id, req.body || {}, req.user.id);
    notifier.notifyCustomerReviewed(payment, order, 'OBSERVADO');
    if (previousStatus === 'PAGADO') notifier.notifyDeliverer(payment, order, 'REVERTIDO');
    notifier.broadcastToManagers(payment);
    const data = await appPaymentModel.getById(id);
    res.json({ success: true, data, message: 'Pago observado. Le avisamos al cliente para que lo corrija.' });
  } catch (error) {
    handleError(res, error, 'Error al observar el pago');
  }
};

const annul = async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pago inválido' });
    const { payment, order, previousStatus } = await appPaymentModel.annul(id, req.body || {}, req.user.id);
    if (previousStatus !== 'PENDIENTE') notifier.notifyCustomerReviewed(payment, order, 'ANULADO');
    if (previousStatus === 'PAGADO') notifier.notifyDeliverer(payment, order, 'REVERTIDO');
    notifier.broadcastToManagers(payment);
    const data = await appPaymentModel.getById(id);
    res.json({ success: true, data, message: 'Pago anulado.' });
  } catch (error) {
    handleError(res, error, 'Error al anular el pago');
  }
};

module.exports = {
  clientOptions,
  clientOrderPayment,
  clientStart,
  clientSubmit,
  clientPay,
  clientCancel,
  getSettings,
  updateSettings,
  updateMethod,
  list,
  stats,
  pendingCount,
  getById,
  confirm,
  observe,
  annul
};
