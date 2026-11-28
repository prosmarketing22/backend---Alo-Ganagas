const ganagasModel = require('../models/ganagasModel');
const compensacionService = require('../services/compensacionService');
const { MANUAL_REWARD_ORIGINS } = require('../models/sqlFragments/ganagasRewards');

/**
 * Obtener historial de movimientos de un cliente
 */
const getCustomerHistory = async (req, res) => {
  try {
    const { id } = req.params;
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      bonus_type: req.query.bonus_type,
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const result = await ganagasModel.getCustomerHistory(id, filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getCustomerHistory:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener saldo y estadisticas de un cliente
 */
const getCustomerBalance = async (req, res) => {
  try {
    const { id } = req.params;
    const balance = await ganagasModel.getCustomerBalance(id);

    if (!balance) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    res.json({ success: true, data: balance });
  } catch (error) {
    console.error('Error en getCustomerBalance:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener resumen general del sistema GANAGAS
 */
const getSummary = async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    const summary = await ganagasModel.getSummary(date_from, date_to);
    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getSummary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener movimientos recientes (para dashboard)
 */
const getRecentMovements = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;
    const movements = await ganagasModel.getRecentMovements(limit);
    res.json({ success: true, data: movements });
  } catch (error) {
    console.error('Error en getRecentMovements:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener clientes con cumpleaños hoy
 * Procesa automaticamente los bonos pendientes antes de devolver la lista
 */
const getBirthdayCustomers = async (req, res) => {
  try {
    // Primero obtener la lista para identificar pendientes
    let customers = await ganagasModel.getCustomersWithBirthdayToday();

    // Procesar automaticamente los bonos pendientes
    const pending = customers.filter(c => !c.birthday_bonus_granted);
    for (const customer of pending) {
      try {
        await compensacionService.grantBirthdayBonus(customer.id, null);
      } catch (err) {
        console.error(`[BirthdayAuto] Error otorgando bono a ${customer.full_name}:`, err.message);
      }
    }

    // Si hubo pendientes procesados, recargar la lista con estados actualizados
    if (pending.length > 0) {
      customers = await ganagasModel.getCustomersWithBirthdayToday();
    }

    res.json({ success: true, data: customers });
  } catch (error) {
    console.error('Error en getBirthdayCustomers:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Otorgar bono de cumpleaños manualmente
 */
const grantBirthdayBonus = async (req, res) => {
  try {
    const { customer_id } = req.body;
    const userId = req.user?.id;

    if (!customer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el cliente' });
    }

    const movement = await compensacionService.grantBirthdayBonus(customer_id, userId);
    res.json({
      success: true,
      data: movement,
      message: 'Bono de cumpleaños otorgado exitosamente'
    });
  } catch (error) {
    console.error('Error en grantBirthdayBonus:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Validar si cliente puede usar su saldo
 */
const validateBalanceUsage = async (req, res) => {
  try {
    const { id } = req.params;
    const { amount } = req.query;

    const amountToUse = parseFloat(amount) || 0;
    const result = await compensacionService.validateBalanceUsage(id, amountToUse);

    res.json({ success: true, data: result });
  } catch (error) {
    console.error('Error en validateBalanceUsage:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener estadisticas de bonos por tipo
 */
const getStatistics = async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    const stats = await compensacionService.getStatistics(date_from, date_to);
    res.json({ success: true, data: stats });
  } catch (error) {
    console.error('Error en getStatistics:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar ajuste manual de saldo
 */
const registerManualAdjustment = async (req, res) => {
  try {
    const { customer_id, amount, description, reward_origin } = req.body;
    const userId = req.user?.id;

    if (!customer_id || amount === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Debe especificar cliente y monto'
      });
    }

    // Origen de la recompensa para el reporte de utilidad (AJUSTE por defecto)
    const origin = String(reward_origin || 'AJUSTE').toUpperCase();
    if (!MANUAL_REWARD_ORIGINS.includes(origin)) {
      return res.status(400).json({
        success: false,
        message: 'Origen del ajuste no válido'
      });
    }

    const movement = await compensacionService.registerMovement({
      customer_id,
      bonus_type: 'AJUSTE_MANUAL',
      amount: parseFloat(amount),
      description: description || 'Ajuste manual de saldo',
      reward_origin: origin,
      userId
    });

    res.json({
      success: true,
      data: movement,
      message: amount >= 0 ? 'Saldo agregado exitosamente' : 'Saldo deducido exitosamente'
    });
  } catch (error) {
    console.error('Error en registerManualAdjustment:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getCustomerHistory,
  getCustomerBalance,
  getSummary,
  getRecentMovements,
  getBirthdayCustomers,
  grantBirthdayBonus,
  validateBalanceUsage,
  getStatistics,
  registerManualAdjustment
};
