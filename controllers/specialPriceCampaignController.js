const specialPriceCampaignModel = require('../models/specialPriceCampaignModel');

// ============================================================
// AJUSTE MANUAL DE PRECIOS ESPECIALES POR GRUPOS (solo GERENTE)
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

const parseId = (value, label = 'Proceso') => {
  const id = parseInt(value, 10);
  if (!Number.isInteger(id) || id <= 0) {
    const error = new Error(`${label} inválido`);
    error.status = 400;
    throw error;
  }
  return id;
};

module.exports = {
  getActive: handle('obtener el proceso de ajuste', async (req, res) => {
    res.json({ success: true, data: await specialPriceCampaignModel.getActive() });
  }),

  start: handle('iniciar el proceso de ajuste', async (req, res) => {
    const data = await specialPriceCampaignModel.start(req.body, req.user);
    res.status(201).json({
      success: true,
      data,
      message: `Proceso iniciado con ${data.stats.total.toLocaleString('en-US')} cliente(s) en ${data.stats.groups_total} grupo(s)`
    });
  }),

  update: handle('actualizar el proceso de ajuste', async (req, res) => {
    res.json({ success: true, data: await specialPriceCampaignModel.update(parseId(req.params.id), req.body) });
  }),

  finish: handle('cerrar el proceso de ajuste', async (req, res) => {
    if (req.body?.confirm !== true) {
      return res.status(400).json({ success: false, error: 'Confirma el cierre del proceso' });
    }
    const stats = await specialPriceCampaignModel.finish(parseId(req.params.id), req.user);
    res.json({
      success: true,
      data: stats,
      message: `Proceso cerrado: ${stats.updated.toLocaleString('en-US')} de ${stats.total.toLocaleString('en-US')} cliente(s) actualizados`
    });
  }),

  listCustomers: handle('obtener los clientes del proceso', async (req, res) => {
    const result = await specialPriceCampaignModel.listCustomers(parseId(req.params.id), req.query);
    res.json({ success: true, data: result.data, pagination: result.pagination });
  }),

  save: handle('guardar los precios especiales', async (req, res) => {
    const id = parseId(req.params.id);
    const results = await specialPriceCampaignModel.save(id, req.body, req.user);
    const saved = results.filter((r) => r.ok).length;
    const failed = results.length - saved;
    res.json({
      success: true,
      data: { results, state: await specialPriceCampaignModel.getStateById(id) },
      message: failed > 0
        ? `${saved} cliente(s) guardado(s); ${failed} no se pudieron guardar`
        : `${saved} cliente(s) guardado(s) correctamente`
    });
  }),

  restoreCustomer: handle('deshacer el ajuste del cliente', async (req, res) => {
    const id = parseId(req.params.id);
    const result = await specialPriceCampaignModel.restoreCustomer(id, parseId(req.params.customerId, 'Cliente'), req.user);
    res.json({
      success: true,
      data: { ...result, state: await specialPriceCampaignModel.getStateById(id) },
      message: result.conflicts.length > 0
        ? `Se restauraron ${result.restored} precio(s). No se tocó: ${result.conflicts.join(', ')} (cambió después).`
        : `Se restauraron ${result.restored} precio(s); el cliente volvió a pendientes`
    });
  }),

  listChanges: handle('obtener el historial de ajustes', async (req, res) => {
    const result = await specialPriceCampaignModel.listChanges(parseId(req.params.id), req.query);
    res.json({ success: true, data: result.data, pagination: result.pagination });
  })
};
