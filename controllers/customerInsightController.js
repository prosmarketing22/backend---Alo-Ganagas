const customerInsightModel = require('../models/customerInsightModel');
const customerHistoryModel = require('../models/customerHistoryModel');
const customerCreditModel = require('../models/customerCreditModel');

// ============================================================
// VISTA 360 DEL CLIENTE (GERENTE y BASE)
// ============================================================

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ORDER_STATUSES = ['PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO'];
const BONUS_TYPES = [
  'BONO_ARRANQUE', 'BONO_REFERIDO', 'BONO_10_REFERIDOS', 'BONO_MANTENIMIENTO',
  'BONO_LEALTAD', 'USO_SALDO', 'AJUSTE_MANUAL'
];

const parseCustomerId = (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ success: false, error: 'Cliente inválido' });
    return null;
  }
  return id;
};

const validDates = (req, res) => {
  const { date_from, date_to } = req.query;
  if ((date_from && !DATE_REGEX.test(date_from)) || (date_to && !DATE_REGEX.test(date_to))) {
    res.status(400).json({ success: false, error: 'Las fechas deben tener formato YYYY-MM-DD' });
    return false;
  }
  return true;
};

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    console.error(`Error en ${label}:`, error);
    res.status(500).json({ success: false, error: `Error al obtener ${label}` });
  }
};

const getOrderContext = handle('el contexto de compra del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id) return;
  const context = await customerInsightModel.getOrderContext(id);
  if (!context) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });
  res.json({ success: true, data: context });
});

const getProfile = handle('la ficha del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id) return;
  const profile = await customerInsightModel.getProfile(id);
  if (!profile) return res.status(404).json({ success: false, error: 'Cliente no encontrado' });
  res.json({ success: true, data: profile });
});

const getHistory = handle('el historial del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id) return;
  const result = await customerHistoryModel.getByCustomer(id, req.query);
  res.json({ success: true, ...result });
});

const getCreditLedger = handle('los créditos del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id) return;
  const ledger = await customerCreditModel.getCustomerLedger(id);
  res.json({ success: true, data: ledger });
});

const getOrders = handle('los pedidos del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id || !validDates(req, res)) return;
  const { status, date_from, date_to, page, limit } = req.query;
  const result = await customerInsightModel.getOrders(id, {
    status: ORDER_STATUSES.includes(status) ? status : undefined,
    date_from,
    date_to,
    page,
    limit
  });
  res.json({ success: true, ...result });
});

const getWallet = handle('la billetera Ganagas del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id || !validDates(req, res)) return;
  const { type, bonus_type, date_from, date_to, page, limit } = req.query;
  const result = await customerInsightModel.getWallet(id, {
    type: ['earned', 'used'].includes(type) ? type : undefined,
    bonus_type: BONUS_TYPES.includes(bonus_type) ? bonus_type : undefined,
    date_from,
    date_to,
    page,
    limit
  });
  res.json({ success: true, ...result });
});

const getLoans = handle('los préstamos del cliente', async (req, res) => {
  const id = parseCustomerId(req, res);
  if (!id) return;
  const loans = await customerInsightModel.getLoans(id);
  res.json({ success: true, data: loans });
});

module.exports = {
  getProfile,
  getOrderContext,
  getHistory,
  getCreditLedger,
  getOrders,
  getWallet,
  getLoans
};
