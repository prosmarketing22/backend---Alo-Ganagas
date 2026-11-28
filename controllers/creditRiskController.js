const creditRiskModel = require('../models/creditRiskModel');
const creditRiskService = require('../services/creditRiskService');

// ============================================================
// RIESGO DE COBRANZA (solo GERENTE)
// ============================================================

const handleError = (res, label, error) => {
  console.error(`Error en ${label}:`, error);
  res.status(error.status || 500).json({
    success: false,
    error: error.status ? error.message : `Error al ${label}`
  });
};

const getSettings = async (req, res) => {
  try {
    const settings = await creditRiskModel.getSettings();
    res.json({ success: true, data: { settings, defaults: creditRiskModel.DEFAULT_SETTINGS, limits: creditRiskModel.LIMITS } });
  } catch (error) {
    handleError(res, 'obtener las reglas de riesgo', error);
  }
};

/**
 * Guarda las reglas y las aplica de inmediato a todos los clientes.
 */
const updateSettings = async (req, res) => {
  try {
    const { settings, error } = creditRiskModel.normalizeSettings(req.body);
    if (error) return res.status(400).json({ success: false, error });

    const saved = await creditRiskModel.updateSettings(settings, req.user?.id);
    const result = await creditRiskService.run();
    res.json({
      success: true,
      data: { settings: { ...saved, last_run_at: new Date().toISOString() }, result },
      message: 'Reglas guardadas y aplicadas'
    });
  } catch (error) {
    handleError(res, 'guardar las reglas de riesgo', error);
  }
};

/**
 * Simula reglas sin guardarlas: a quiénes marcaría o liberaría hoy.
 */
const preview = async (req, res) => {
  try {
    const { settings, error } = creditRiskModel.normalizeSettings(req.body);
    if (error) return res.status(400).json({ success: false, error });
    const result = await creditRiskService.run({ apply: false, settings });
    res.json({ success: true, data: result });
  } catch (error) {
    handleError(res, 'simular las reglas de riesgo', error);
  }
};

const runNow = async (req, res) => {
  try {
    const result = await creditRiskService.run();
    res.json({ success: true, data: result });
  } catch (error) {
    handleError(res, 'evaluar el riesgo de cobranza', error);
  }
};

const getRiskCustomers = async (req, res) => {
  try {
    const data = await creditRiskService.getRiskCustomers();
    res.json({ success: true, data });
  } catch (error) {
    handleError(res, 'obtener los clientes en riesgo', error);
  }
};

const clearCustomer = async (req, res) => {
  try {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';
    const data = await creditRiskService.clearManually(req.params.id, req.user, notes);
    res.json({ success: true, data, message: 'Riesgo de cobranza quitado' });
  } catch (error) {
    handleError(res, 'quitar el riesgo de cobranza', error);
  }
};

module.exports = {
  getSettings,
  updateSettings,
  preview,
  runNow,
  getRiskCustomers,
  clearCustomer
};
