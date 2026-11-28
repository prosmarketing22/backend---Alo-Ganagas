const maintenanceTechModel = require('../models/maintenanceTechModel');
const notificationService = require('../services/notificationService');

const { MaintenanceError } = maintenanceTechModel;

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof MaintenanceError) {
      return res.status(error.status || 400).json({
        success: false,
        message: error.message,
        error: error.message,
        code: error.code,
        errors: error.errors
      });
    }
    console.error(`Error en ${label}:`, error);
    res.status(500).json({ success: false, message: 'Error interno al procesar el mantenimiento', error: error.message });
  }
};

// ============================================================
// Configuración (GERENTE)
// ============================================================

const getConfig = handle('getConfig', async (req, res) => {
  res.json({ success: true, data: await maintenanceTechModel.getConfig() });
});

const updateSettings = handle('updateSettings', async (req, res) => {
  const settings = await maintenanceTechModel.updateSettings(req.body || {}, req.user.id);
  res.json({ success: true, data: settings, message: 'Catálogos guardados' });
});

const createType = handle('createType', async (req, res) => {
  const type = await maintenanceTechModel.createType(req.body || {}, req.user.id);
  res.status(201).json({ success: true, data: type, message: 'Tipo de servicio creado' });
});

const updateType = handle('updateType', async (req, res) => {
  const type = await maintenanceTechModel.updateType(Number(req.params.id), req.body || {}, req.user.id);
  res.json({ success: true, data: type, message: 'Tipo de servicio guardado' });
});

const reorderTypes = handle('reorderTypes', async (req, res) => {
  const types = await maintenanceTechModel.reorderTypes(req.body?.ids, req.user.id);
  res.json({ success: true, data: types });
});

const deleteType = handle('deleteType', async (req, res) => {
  await maintenanceTechModel.deleteType(Number(req.params.id));
  res.json({ success: true, message: 'Tipo de servicio eliminado' });
});

// ============================================================
// Repartidor
// ============================================================

const getTechnicianForm = handle('getTechnicianForm', async (req, res) => {
  const data = await maintenanceTechModel.getTechnicianForm(Number(req.params.id), req.user.id);
  res.json({ success: true, data });
});

const uploadServicePhoto = handle('uploadServicePhoto', async (req, res) => {
  const slot = String(req.body?.slot || '').toUpperCase();
  const data = await maintenanceTechModel.saveServicePhoto(Number(req.params.id), req.user.id, slot, req.file);
  res.status(201).json({ success: true, data });
});

const completeService = handle('completeService', async (req, res) => {
  const summary = await maintenanceTechModel.completeTechnicalService(Number(req.params.id), req.user.id, req.body || {});
  // Sincronización con Gerencia/Base y aviso al cliente (no bloquea la respuesta)
  notificationService.notifyMaintenanceCompleted(summary);
  res.json({
    success: true,
    message: 'Mantenimiento registrado correctamente',
    data: summary
  });
});

// ============================================================
// Gerencia / Base
// ============================================================

const listServices = handle('listServices', async (req, res) => {
  const result = await maintenanceTechModel.listServices(req.query);
  res.json({ success: true, data: result.data, pagination: result.pagination });
});

const getServiceDetail = handle('getServiceDetail', async (req, res) => {
  const service = await maintenanceTechModel.getServiceDetail(Number(req.params.id));
  if (!service) return res.status(404).json({ success: false, message: 'Servicio no encontrado', error: 'Servicio no encontrado' });
  res.json({ success: true, data: service });
});

const getCustomerEquipment = handle('getCustomerEquipment', async (req, res) => {
  res.json({ success: true, data: await maintenanceTechModel.getCustomerEquipment(Number(req.params.customerId)) });
});

const resolveFollowUp = handle('resolveFollowUp', async (req, res) => {
  await maintenanceTechModel.resolveFollowUp(Number(req.params.id), req.user.id, req.body?.notes);
  res.json({ success: true, message: 'Seguimiento marcado como atendido' });
});

const getReports = handle('getReports', async (req, res) => {
  res.json({ success: true, data: await maintenanceTechModel.getReports(req.query) });
});

const getCalendar = handle('getCalendar', async (req, res) => {
  res.json({ success: true, data: await maintenanceTechModel.getCalendar(req.query) });
});

module.exports = {
  getConfig,
  updateSettings,
  createType,
  updateType,
  reorderTypes,
  deleteType,
  getTechnicianForm,
  uploadServicePhoto,
  completeService,
  listServices,
  getServiceDetail,
  getCustomerEquipment,
  resolveFollowUp,
  getReports,
  getCalendar
};
