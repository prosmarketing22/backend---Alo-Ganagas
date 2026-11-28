const purchaseModel = require('../models/purchaseModel');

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
    const purchase = await purchaseModel.create(req.body || {}, req.user?.id || null);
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
    const purchase = await purchaseModel.addPayment(id, req.body || {}, req.user?.id || null);
    res.status(201).json({ success: true, data: purchase, message: 'Pago registrado' });
  } catch (error) {
    sendError(res, error, 'Error al registrar el pago');
  }
};

const paySupplier = async (req, res) => {
  try {
    const result = await purchaseModel.paySupplier(req.body || {}, req.user?.id || null);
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
  getPayables,
  getPayments
};
