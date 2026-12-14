const homeServiceModel = require('../models/homeServiceModel');
const notifier = require('../services/homeServiceNotifier');

const { HomeServiceError } = homeServiceModel;

const handle = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof HomeServiceError || (error?.status && error.status < 500 && error.message)) {
      return res.status(error.status || 400).json({
        success: false,
        message: error.message,
        error: error.message,
        code: error.code
      });
    }
    console.error(`Error en homeService.${label}:`, error);
    res.status(500).json({ success: false, message: 'Error interno al procesar el servicio', error: error.message });
  }
};

const actor = (req) => ({ id: req.user.id, role: req.user.role_code || req.user.rol || req.user.role?.code });
const idParam = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HomeServiceError('Solicitud no válida', 400);
  return id;
};

// ============================================================
// Configuración / tarifas
// ============================================================

const getSettings = handle('getSettings', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getSettings() });
});

const updateSettings = handle('updateSettings', async (req, res) => {
  const data = await homeServiceModel.updateSettings(req.body || {}, req.user.id);
  res.json({ success: true, data, message: 'Tarifas y opciones guardadas' });
});

// ============================================================
// Cliente (App)
// ============================================================

const clientCatalog = handle('clientCatalog', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getClientCatalog(req.user.id) });
});

const clientList = handle('clientList', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.listForCustomer(req.user.id) });
});

const clientDetail = handle('clientDetail', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getForCustomer(req.user.id, idParam(req)) });
});

const clientCreate = handle('clientCreate', async (req, res) => {
  const { request, created } = await homeServiceModel.createRequest(req.user.id, req.body || {}, req.file);
  if (created) notifier.newRequest(request.id);
  res.status(created ? 201 : 200).json({
    success: true,
    data: request,
    message: 'Solicitud registrada. Te contactaremos para coordinar tu servicio.'
  });
});

const clientAccept = handle('clientAccept', async (req, res) => {
  const request = await homeServiceModel.acceptPrice(req.user.id, idParam(req));
  notifier.changed(request.id, 'ACEPTADO_CLIENTE', {}, req.user.id);
  res.json({ success: true, data: request, message: 'Servicio confirmado' });
});

const clientCancel = handle('clientCancel', async (req, res) => {
  const { request } = await homeServiceModel.cancelByCustomer(req.user.id, idParam(req), req.body?.reason);
  notifier.changed(request.id, 'CANCELADO', { byCustomer: true }, req.user.id);
  res.json({ success: true, data: request, message: 'Solicitud cancelada' });
});

// ============================================================
// Gerencia / Base
// ============================================================

const list = handle('list', async (req, res) => {
  const result = await homeServiceModel.listRequests(req.query);
  res.json({ success: true, ...result });
});

const detail = handle('detail', async (req, res) => {
  const data = await homeServiceModel.getRequestDetail(idParam(req));
  if (!data) return res.status(404).json({ success: false, message: 'Solicitud no encontrada' });
  res.json({ success: true, data });
});

const workers = handle('workers', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.listWorkers() });
});

const customerHistory = handle('customerHistory', async (req, res) => {
  const customerId = Number(req.params.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) throw new HomeServiceError('Cliente no válido');
  res.json({ success: true, data: await homeServiceModel.listCustomerHistory(customerId) });
});

/** Ejecuta una acción de Gerencia/Base y responde con el detalle actualizado */
const staffAction = (label, run, notifyAction, message) => handle(label, async (req, res) => {
  const id = idParam(req);
  const user = actor(req);
  const context = await run(id, user, req.body || {});
  if (notifyAction) notifier.changed(id, typeof notifyAction === 'function' ? notifyAction(context) : notifyAction, context || {}, user.id);
  res.json({ success: true, data: await homeServiceModel.getRequestDetail(id), message });
});

const evaluate = staffAction('evaluate', (id, user) => homeServiceModel.startEvaluation(id, user), 'EVALUACION', 'Solicitud en evaluación');
const setPrice = staffAction('setPrice', (id, user, body) => homeServiceModel.setPrice(id, user, body), 'PRECIO', 'Precio guardado');
const confirm = staffAction('confirm', (id, user, body) => homeServiceModel.confirmRequest(id, user, body), 'CONFIRMADO', 'Servicio confirmado');
const schedule = staffAction('schedule', (id, user, body) => homeServiceModel.scheduleRequest(id, user, body), 'PROGRAMADO', 'Programación guardada');
const cancel = staffAction('cancel', (id, user, body) => homeServiceModel.cancelByStaff(id, user, body.reason), 'CANCELADO', 'Solicitud cancelada');
const notes = staffAction('notes', (id, user, body) => homeServiceModel.updateStaffNotes(id, user, body.staff_notes), null, 'Notas guardadas');
const costs = staffAction('costs', (id, user, body) => homeServiceModel.updateCosts(id, user, body), 'NOTAS', 'Gastos guardados');
const registerPayment = staffAction('registerPayment', (id, user, body) => homeServiceModel.registerPayment(id, user, body), 'PAGO', 'Pago registrado');

const voidPayment = handle('voidPayment', async (req, res) => {
  const paymentId = Number(req.params.paymentId);
  if (!Number.isInteger(paymentId) || paymentId <= 0) throw new HomeServiceError('Pago no válido');
  const { requestId } = await homeServiceModel.voidPayment(paymentId, actor(req), req.body?.reason);
  notifier.changed(requestId, 'PAGO', {}, req.user.id);
  res.json({ success: true, data: await homeServiceModel.getRequestDetail(requestId), message: 'Pago anulado' });
});

const reports = handle('reports', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getReports(req.query) });
});

// ============================================================
// Trabajador (App del repartidor)
// ============================================================

const workerList = handle('workerList', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.listForWorker(req.user.id, req.query.scope) });
});

const workerDetail = handle('workerDetail', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getForWorker(req.user.id, idParam(req)) });
});

const workerAction = (label, run, notifyAction, message) => handle(label, async (req, res) => {
  const id = idParam(req);
  const user = actor(req);
  const context = await run(id, user, req.body || {});
  if (notifyAction) notifier.changed(id, notifyAction, context || {}, user.id);
  res.json({ success: true, data: await homeServiceModel.getForWorker(user.id, id), message });
});

const workerOnTheWay = workerAction('workerOnTheWay', (id, user) => homeServiceModel.markOnTheWay(id, user), 'EN_CAMINO', 'Marcado: en camino');
const workerStart = workerAction('workerStart', (id, user) => homeServiceModel.startService(id, user), 'EN_PROCESO', 'Servicio iniciado');
const workerFinish = workerAction('workerFinish', (id, user, body) => homeServiceModel.finishService(id, user, body), 'FINALIZADO', 'Servicio finalizado');

const workerAddPhoto = handle('workerAddPhoto', async (req, res) => {
  const data = await homeServiceModel.addWorkerPhoto(idParam(req), actor(req), req.body?.slot, req.file);
  res.status(201).json({ success: true, data });
});

const workerRemovePhoto = handle('workerRemovePhoto', async (req, res) => {
  const data = await homeServiceModel.removeWorkerPhoto(idParam(req), actor(req), req.body?.slot, req.body?.url);
  res.json({ success: true, data });
});

module.exports = {
  getSettings,
  updateSettings,
  clientCatalog,
  clientList,
  clientDetail,
  clientCreate,
  clientAccept,
  clientCancel,
  list,
  detail,
  workers,
  customerHistory,
  evaluate,
  setPrice,
  confirm,
  schedule,
  cancel,
  notes,
  costs,
  registerPayment,
  voidPayment,
  reports,
  workerList,
  workerDetail,
  workerOnTheWay,
  workerStart,
  workerFinish,
  workerAddPhoto,
  workerRemovePhoto
};
