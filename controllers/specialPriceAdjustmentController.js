const specialPriceAdjustmentModel = require('../models/specialPriceAdjustmentModel');

// ============================================================
// AJUSTE MASIVO DE PRECIOS ESPECIALES (solo GERENTE)
// ============================================================

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error(`Error en ${label}:`, error);
    res.status(error.status || 500).json({
      success: false,
      error: error.status ? error.message : `Error al ${label}`
    });
  }
};

const parseId = (req) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    const error = new Error('Ajuste inválido');
    error.status = 400;
    throw error;
  }
  return id;
};

module.exports = {
  getOptions: handle('obtener las opciones del ajuste', async (req, res) => {
    res.json({ success: true, data: await specialPriceAdjustmentModel.getOptions() });
  }),

  preview: handle('generar la vista previa', async (req, res) => {
    res.json({ success: true, data: await specialPriceAdjustmentModel.preview(req.body) });
  }),

  apply: handle('aplicar el ajuste', async (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ success: false, error: 'Confirma el ajuste antes de aplicarlo' });
    }
    const data = await specialPriceAdjustmentModel.apply(req.body, req.user);
    res.status(201).json({
      success: true,
      data,
      message: `Ajuste aplicado a ${data.summary.affected_prices} precio(s) especial(es) de ${data.summary.affected_customers} cliente(s)`
    });
  }),

  list: handle('obtener el historial de ajustes', async (req, res) => {
    const result = await specialPriceAdjustmentModel.list(req.query);
    res.json({ success: true, data: result.data, pagination: result.pagination });
  }),

  getItems: handle('obtener el detalle del ajuste', async (req, res) => {
    res.json({ success: true, data: await specialPriceAdjustmentModel.getItems(parseId(req)) });
  }),

  revert: handle('revertir el ajuste', async (req, res) => {
    const data = await specialPriceAdjustmentModel.revert(parseId(req), req.user);
    res.json({
      success: true,
      data,
      message: data.conflicts > 0
        ? `Se restauraron ${data.reverted} precio(s). ${data.conflicts} no se tocaron porque cambiaron después del ajuste.`
        : `Se restauraron ${data.reverted} precio(s) especial(es)`
    });
  })
};
