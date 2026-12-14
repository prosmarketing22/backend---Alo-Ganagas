const purchaseModel = require('../models/purchaseModel');
const { withUploadedVouchers, removeVouchers } = require('../utils/purchaseVouchers');

/**
 * Responde un error: los de validación (PurchaseError) con su estado y mensaje;
 * los de stock del servicio de inventario como 400; el resto como 500.
 */
const sendError = (res, error, fallbackMessage) => {
  if (error instanceof purchaseModel.PurchaseError) {
    return res.status(error.status).json({ success: false, error: error.message });
  }
  if (/stock insuficiente/i.test(error.message || '')) {
    return res.status(400).json({ success: false, error: error.message });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ success: false, error: fallbackMessage });
};

const parseId = (value) => {
  const id = parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/**
 * Datos de la petición. Con comprobantes llega como multipart: los datos van en el campo
 * "payload" (JSON) y los archivos en voucher_<METODO>; sin comprobantes llega como JSON normal.
 */
const readPayload = (req) => {
  const body = req.body || {};
  if (typeof body.payload !== 'string') return body;
  try {
    const parsed = JSON.parse(body.payload);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // cae al error de abajo
  }
  throw new purchaseModel.PurchaseError('Los datos del pago no son válidos');
};

const getAll = async (req, res) => {
  try {
    const result = await purchaseModel.getAll(req.query);
    res.json({ success: true, data: result.data, pagination: result.pagination });
  } catch (error) {
    sendError(res, error, 'Error al obtener las compras');
  }
};

const getStats = async (req, res) => {
  try {
    const stats = await purchaseModel.getStats(req.query);
    res.json({ success: true, data: stats });
  } catch (error) {
    sendError(res, error, 'Error al obtener los totales de compras');
  }
};

const getById = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'ID de compra inválido' });
  try {
    const purchase = await purchaseModel.getById(id);
    if (!purchase) return res.status(404).json({ success: false, error: 'Compra no encontrada' });
    res.json({ success: true, data: purchase });
  } catch (error) {
    sendError(res, error, 'Error al obtener la compra');
  }
};

const create = async (req, res) => {
  try {
    const data = readPayload(req);
    const purchase = await withUploadedVouchers(req.files, 'compra', (vouchers) => (
      purchaseModel.create(data, req.user?.id || null, vouchers)
    ));
    res.status(201).json({
      success: true,
      data: purchase,
      message: `Compra ${purchase.purchase_number} registrada`
    });
  } catch (error) {
    sendError(res, error, 'Error al registrar la compra');
  }
};

const update = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'ID de compra inválido' });
  try {
    const purchase = await purchaseModel.update(id, req.body || {}, req.user?.id || null);
    res.json({ success: true, data: purchase, message: 'Datos de la compra actualizados' });
  } catch (error) {
    sendError(res, error, 'Error al actualizar la compra');
  }
};

const annul = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'ID de compra inválido' });
  try {
    const purchase = await purchaseModel.annul(id, req.body?.reason, req.user?.id || null);
    res.json({ success: true, data: purchase, message: `Compra ${purchase.purchase_number} anulada` });
  } catch (error) {
    sendError(res, error, 'Error al anular la compra');
  }
};

const addPayment = async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'ID de compra inválido' });
  try {
    const data = readPayload(req);
    const purchase = await withUploadedVouchers(req.files, `compra_${id}`, (vouchers) => (
      purchaseModel.addPayment(id, data, req.user?.id || null, vouchers)
    ));
    res.status(201).json({ success: true, data: purchase, message: 'Pago registrado' });
  } catch (error) {
    sendError(res, error, 'Error al registrar el pago');
  }
};

const paySupplier = async (req, res) => {
  try {
    const data = readPayload(req);
    const supplierId = parseId(data.supplier_id) || 'sin';
    const result = await withUploadedVouchers(req.files, `proveedor_${supplierId}`, (vouchers) => (
      purchaseModel.paySupplier(data, req.user?.id || null, vouchers)
    ));
    res.status(201).json({ success: true, data: result, message: 'Pago al proveedor registrado' });
  } catch (error) {
    sendError(res, error, 'Error al registrar el pago al proveedor');
  }
};

const annulPayment = async (req, res) => {
  const id = parseId(req.params.paymentId);
  if (!id) return res.status(400).json({ success: false, error: 'ID de pago inválido' });
  try {
    const purchase = await purchaseModel.annulPayment(id, req.body?.reason, req.user?.id || null);
    res.json({ success: true, data: purchase, message: 'Pago anulado' });
  } catch (error) {
    sendError(res, error, 'Error al anular el pago');
  }
};

/**
 * POST /api/purchases/payments/:paymentId/voucher (campo "voucher")
 * Adjunta o cambia el comprobante de un pago ya registrado.
 */
const attachPaymentVoucher = async (req, res) => {
  const id = parseId(req.params.paymentId);
  if (!id) return res.status(400).json({ success: false, error: 'ID de pago inválido' });
  const files = (req.files || []).filter(file => file.fieldname === 'voucher').slice(0, 1);
  if (!files.length) return res.status(400).json({ success: false, error: 'Adjunta la imagen o el PDF del comprobante' });
  try {
    const result = await withUploadedVouchers(files, `pago_${id}`, (vouchers) => (
      purchaseModel.attachPaymentVoucher(id, vouchers['*'], req.user?.id || null)
    ));
    // El comprobante anterior ya no lo usa ningún pago: se borra de S3
    await removeVouchers(result.replacedVouchers);
    res.json({
      success: true,
      data: result.purchase,
      updated: result.updatedCount,
      message: result.replacedVouchers.length ? 'Comprobante cambiado' : 'Comprobante adjuntado'
    });
  } catch (error) {
    sendError(res, error, 'Error al adjuntar el comprobante');
  }
};

const getPayables = async (req, res) => {
  try {
    const result = await purchaseModel.getPayables(req.query);
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(res, error, 'Error al obtener las cuentas por pagar');
  }
};

const getPayments = async (req, res) => {
  try {
    const result = await purchaseModel.getPayments(req.query);
    res.json({ success: true, data: result.data, totals: result.totals, pagination: result.pagination });
  } catch (error) {
    sendError(res, error, 'Error al obtener los pagos a proveedores');
  }
};

module.exports = {
  getAll,
  getStats,
  getById,
  create,
  update,
  annul,
  addPayment,
  paySupplier,
  annulPayment,
  attachPaymentVoucher,
  getPayables,
  getPayments
};
