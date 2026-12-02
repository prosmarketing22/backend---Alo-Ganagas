const path = require('path');
const collectionOperationModel = require('../models/collectionOperationModel');
const collectionStaffModel = require('../models/collectionStaffModel');
const collectionHistoryModel = require('../models/collectionHistoryModel');
const s3Service = require('../services/s3Service');
const socketService = require('../services/socketService');
const pool = require('../config/db');

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status || error.status >= 500) console.error(`Error en ${label}:`, error);
    res.status(error.status || 500).json({
      success: false,
      message: error.status ? error.message : 'Error interno al procesar el cobro',
      error: error.message
    });
  }
};

/** Avisar a Gerencia y Base para que refresquen sus vistas al instante */
const notifyStaff = async (operation) => {
  try {
    const { rows } = await pool.query(`
      SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.code IN ('GERENTE', 'BASE') AND u.status = 'active'
    `);
    socketService.emitToUsers(rows.map((r) => r.id), 'customer_collection_registered', {
      operation_number: operation.operation_number,
      customer_id: operation.customer_id,
      customer_name: operation.customer_name,
      collected_by_name: operation.collected_by_name,
      amount: operation.amount,
      balloons_returned: operation.balloons_returned,
      bidons_returned: operation.bidons_returned
    });
  } catch (error) {
    console.error('No se pudo notificar el cobro a Gerencia/Base:', error.message);
  }
};

const listCustomers = handle('listCustomers', async (req, res) => {
  const data = await collectionOperationModel.listCustomers({ search: req.query.search, userId: req.user.id });
  res.json({ success: true, data });
});

const getCustomer = handle('getCustomer', async (req, res) => {
  const data = await collectionOperationModel.getCustomerForCollection(Number(req.params.customerId), req.user.id);
  res.json({ success: true, data });
});

const listMine = handle('listMine', async (req, res) => {
  const data = await collectionOperationModel.listMyOperations(req.user.id, req.query.days);
  res.json({ success: true, data });
});

/**
 * Historial de Cobros (repartidor, solo lectura): "Mis cobros" o "Todos los cobros".
 * GET /api/collections/history?scope=mine|all&search=&date_from=&date_to=&user_id=&payment_method=&status=&page=&limit=
 */
const listHistory = handle('listCollectionHistory', async (req, res) => {
  const result = await collectionHistoryModel.getHistory(req.query, req.user.id);
  res.json({ success: true, ...result });
});

/** GET /api/collections/history/options: repartidores y métodos para los filtros */
const getHistoryOptions = handle('getCollectionHistoryOptions', async (req, res) => {
  const data = await collectionHistoryModel.getFilterOptions();
  res.json({ success: true, data: { ...data, me: req.user.id } });
});

/** Comprobantes (campo voucher_<METODO>) → S3, igual que el cobro de créditos existente */
const uploadVouchers = async (req) => {
  const voucherPaths = {};
  for (const file of req.files || []) {
    const method = String(file.fieldname || '').replace(/^voucher_?/, '').toUpperCase() || String(req.body.payment_method || '').toUpperCase();
    const ext = path.extname(file.originalname || '') || '.jpg';
    const key = `credit_vouchers/collection_${req.body.customer_id}_${method}_${Date.now()}${ext}`;
    await s3Service.uploadFile(key, file.buffer, file.mimetype);
    voucherPaths[method] = `/uploads/${key}`;
  }
  return voucherPaths;
};

const registerWith = (staff) => async (req, res) => {
  const voucherPaths = await uploadVouchers(req);
  const operation = await collectionOperationModel.registerOperation(req.body, req.user, voucherPaths, { staff });
  if (!operation.duplicate) notifyStaff(operation);
  res.status(operation.duplicate ? 200 : 201).json({
    success: true,
    message: operation.duplicate ? 'Esta operación ya estaba registrada' : 'Cobro y devolución registrados',
    data: operation
  });
};

const register = handle('registerCollection', registerWith(false));

// ---------- Gerencia y Base: créditos y cobros unificados ----------

const staffListCustomers = handle('staffListCustomers', async (req, res) => {
  const data = await collectionStaffModel.listCustomers(req.query);
  res.json({ success: true, data });
});

const staffGetCustomer = handle('staffGetCustomer', async (req, res) => {
  const data = await collectionStaffModel.getCustomer(req.params.customerId);
  res.json({ success: true, data });
});

const staffGetHistory = handle('staffGetHistory', async (req, res) => {
  const data = await collectionStaffModel.getCustomerHistory(req.params.customerId, req.query);
  res.json({ success: true, data });
});

const staffListOperations = handle('staffListOperations', async (req, res) => {
  const data = await collectionStaffModel.listOperations(req.query);
  res.json({ success: true, data });
});

/** Gerencia/Base registran el cobro y/o recojo a nombre del repartidor que lo hizo */
const staffRegister = handle('staffRegisterCollection', registerWith(true));

const getReport = handle('getCollectionsReport', async (req, res) => {
  const data = await collectionOperationModel.getReport(req.query);
  res.json({ success: true, data });
});

module.exports = {
  listCustomers,
  getCustomer,
  listMine,
  listHistory,
  getHistoryOptions,
  register,
  getReport,
  staffListCustomers,
  staffGetCustomer,
  staffGetHistory,
  staffListOperations,
  staffRegister
};
