const homeServiceModel = require('../models/homeServiceModel');
const costModel = require('../models/homeServiceCostModel');
const availability = require('../models/homeServiceAvailability');
const { getSettings } = require('../models/homeServiceShared');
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
        code: error.code,
        details: error.details
      });
    }
    console.error(`Error en homeService.${label}:`, error);
    res.status(500).json({ success: false, message: 'Error interno al procesar el servicio', error: error.message });
  }
};

const actor = (req) => ({ id: req.user.id, role: req.user.role_code || req.user.rol || req.user.role?.code });
const idParam = (req, name = 'id') => {
  const id = Number(req.params[name]);
  if (!Number.isInteger(id) || id <= 0) throw new HomeServiceError('Solicitud no válida', 400);
  return id;
};

// ============================================================
// Configuración / tarifas / repartidores habilitados
// ============================================================

const getSettingsHandler = handle('getSettings', async (req, res) => {
  const settings = await homeServiceModel.getSettings();
  res.json({ success: true, data: { ...settings, zone_suggestions: await homeServiceModel.getZoneSuggestions(settings) } });
});

const updateSettings = handle('updateSettings', async (req, res) => {
  const data = await homeServiceModel.updateSettings(req.body || {}, req.user.id);
  res.json({ success: true, data, message: 'Tarifas y opciones guardadas' });
});

const technicians = handle('technicians', async (req, res) => {
  res.json({ success: true, data: await availability.listTechnicians() });
});

const updateTechnician = handle('updateTechnician', async (req, res) => {
  const data = await availability.updateTechnician(idParam(req, 'userId'), req.body || {}, req.user.id);
  res.json({ success: true, data, message: 'Habilitación guardada' });
});

const itemsCatalog = handle('itemsCatalog', async (req, res) => {
  const settings = await getSettings();
  res.json({
    success: true,
    data: {
      warehouse: settings.items_warehouse,
      products: await costModel.getItemsCatalog(settings.items_warehouse?.id)
    }
  });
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
  const { request, wasPublished } = await homeServiceModel.cancelByCustomer(req.user.id, idParam(req), req.body?.reason);
  notifier.changed(request.id, 'CANCELADO', { byCustomer: true, wasPublished }, req.user.id);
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

/** Disponibilidad de los repartidores (habilitación, caja, situación actual y agenda del día) */
const workers = handle('workers', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.listWorkers(req.query) });
});

const customerHistory = handle('customerHistory', async (req, res) => {
  const customerId = Number(req.params.customerId);
  if (!Number.isInteger(customerId) || customerId <= 0) throw new HomeServiceError('Cliente no válido');
  res.json({ success: true, data: await homeServiceModel.listCustomerHistory(customerId) });
});

/** Generar servicio (Gerencia / Base) */
const create = handle('create', async (req, res) => {
  const user = actor(req);
  const result = await homeServiceModel.createByStaff(user, req.body || {});
  if (result.created) notifier.changed(result.id, 'GENERADO', result, user.id);
  const messages = {
    PUBLICAR: 'Servicio generado y publicado: los repartidores habilitados ya pueden aceptarlo',
    ASIGNAR: 'Servicio generado y asignado: el repartidor ya lo ve en su App',
    GUARDAR: 'Servicio generado: queda por asignar'
  };
  res.status(result.created ? 201 : 200).json({
    success: true,
    data: await homeServiceModel.getRequestDetail(result.id),
    message: result.created ? messages[result.dispatch] : 'Este servicio ya se había generado'
  });
});

/** Ejecuta una acción de Gerencia/Base y responde con el detalle actualizado */
const staffAction = (label, run, notifyAction, message) => handle(label, async (req, res) => {
  const id = idParam(req);
  const user = actor(req);
  const context = await run(id, user, req.body || {}, req);
  if (notifyAction) {
    const action = typeof notifyAction === 'function' ? notifyAction(context) : notifyAction;
    if (action) notifier.changed(id, action, context || {}, user.id);
  }
  res.json({ success: true, data: await homeServiceModel.getRequestDetail(id), message: typeof message === 'function' ? message(context) : message });
});

const evaluate = staffAction('evaluate', (id, user) => homeServiceModel.startEvaluation(id, user), 'EVALUACION', 'Solicitud en evaluación');
const setPrice = staffAction('setPrice', (id, user, body) => homeServiceModel.setPrice(id, user, body), 'PRECIO', 'Precio guardado');
const confirm = staffAction('confirm', (id, user, body) => homeServiceModel.confirmRequest(id, user, body), 'CONFIRMADO', 'Servicio confirmado');
const schedule = staffAction(
  'schedule',
  (id, user, body) => homeServiceModel.scheduleRequest(id, user, body),
  'PROGRAMADO',
  (ctx) => {
    if (ctx.workerId && ctx.workerChanged) return 'Programado y asignado: el repartidor ya lo ve en su App';
    if (ctx.publishedNow) return 'Publicado: los repartidores habilitados ya pueden aceptarlo';
    return 'Programación guardada';
  }
);
const details = staffAction('details', (id, user, body) => homeServiceModel.updateDetails(id, user, body), () => 'DATOS', 'Datos del servicio guardados');
const cancel = staffAction('cancel', (id, user, body) => homeServiceModel.cancelByStaff(id, user, body.reason), 'CANCELADO', 'Solicitud cancelada');
const notes = staffAction('notes', (id, user, body) => homeServiceModel.updateStaffNotes(id, user, body.staff_notes), null, 'Notas guardadas');
const costs = staffAction('costs', (id, user, body) => costModel.setCostsByManager(id, user, body), 'NOTAS', 'Costos guardados');
const registerPayment = staffAction('registerPayment', (id, user, body) => homeServiceModel.registerPayment(id, user, body), 'PAGO', 'Pago registrado');

const staffAddItem = staffAction('staffAddItem', (id, user, body) => costModel.addItem(id, user, body), 'INSUMO', 'Producto registrado');
const decideItem = staffAction(
  'decideItem',
  (id, user, body, req) => costModel.decideItem(id, idParam(req, 'itemId'), user, body)
    .then((ctx) => ({ ...ctx, itemName: ctx.item.name, note: body.note })),
  'APROBACION_RESUELTA',
  (ctx) => (ctx.approved ? 'Aprobado: el repartidor ya puede usarlo' : 'Rechazado: se avisó al repartidor')
);
const staffVoidItem = staffAction('staffVoidItem', (id, user, body, req) => costModel.voidItem(id, idParam(req, 'itemId'), user, body.reason), 'INSUMO', 'Producto quitado');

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
// Repartidor (App)
// ============================================================

const workerList = handle('workerList', async (req, res) => {
  const scope = ['active', 'history', 'available'].includes(req.query.scope) ? req.query.scope : 'active';
  const result = await homeServiceModel.listForWorker(req.user.id, scope);
  res.json({ success: true, ...result });
});

const workerCounters = handle('workerCounters', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.workerCounters(req.user.id) });
});

const workerDetail = handle('workerDetail', async (req, res) => {
  res.json({ success: true, data: await homeServiceModel.getForWorker(req.user.id, idParam(req)) });
});

const workerAction = (label, run, notifyAction, message) => handle(label, async (req, res) => {
  const id = idParam(req);
  const user = actor(req);
  const context = await run(id, user, req.body || {}, req);
  const action = typeof notifyAction === 'function' ? notifyAction(context) : notifyAction;
  if (action) notifier.changed(id, action, context || {}, user.id);
  let data = null;
  try {
    data = await homeServiceModel.getForWorker(user.id, id);
  } catch (error) {
    // Al devolver el servicio deja de ser suyo: se responde sin el detalle
    if (!(error instanceof HomeServiceError)) throw error;
  }
  res.json({ success: true, data, message: typeof message === 'function' ? message(context) : message });
});

const workerAccept = workerAction(
  'workerAccept',
  (id, user) => homeServiceModel.acceptService(id, user),
  (ctx) => (ctx.alreadyMine ? null : 'ACEPTADO_TRABAJADOR'),
  (ctx) => (ctx.alreadyMine ? 'Este servicio ya es tuyo' : '¡Servicio aceptado! Ya está en Mis servicios')
);
const workerReturn = workerAction('workerReturn', (id, user, body) => homeServiceModel.returnService(id, user, body.reason), 'DEVUELTO', 'Servicio devuelto a la oficina');
const workerConfirmAttention = workerAction('workerConfirmAttention', (id, user) => homeServiceModel.confirmAttention(id, user), (ctx) => (ctx.already ? null : 'ATENCION'), 'Atención confirmada');
const workerOnTheWay = workerAction('workerOnTheWay', (id, user) => homeServiceModel.markOnTheWay(id, user), 'EN_CAMINO', 'Marcado: en camino');
const workerArrived = workerAction('workerArrived', (id, user) => homeServiceModel.markArrived(id, user), 'EN_DOMICILIO', 'Marcado: llegaste al domicilio');
const workerStart = workerAction('workerStart', (id, user) => homeServiceModel.startService(id, user), 'EN_PROCESO', 'Servicio iniciado');
const workerFinish = workerAction('workerFinish', (id, user, body) => homeServiceModel.finishService(id, user, body), 'FINALIZADO', 'Servicio finalizado');
const workerAddItem = workerAction(
  'workerAddItem',
  (id, user, body) => costModel.addItem(id, user, body).then((ctx) => ({ ...ctx, itemName: ctx.item.name, itemCost: ctx.item.total_cost, note: ctx.item.request_note })),
  (ctx) => (ctx.pendingApproval ? 'APROBACION_SOLICITADA' : 'INSUMO'),
  (ctx) => (ctx.pendingApproval ? 'Enviado para aprobación de la oficina' : 'Producto registrado')
);
const workerVoidItem = workerAction('workerVoidItem', (id, user, body, req) => costModel.voidItem(id, idParam(req, 'itemId'), user, body.reason), 'INSUMO', 'Producto quitado');

const workerAddPhoto = handle('workerAddPhoto', async (req, res) => {
  const data = await homeServiceModel.addWorkerPhoto(idParam(req), actor(req), req.body?.slot, req.file);
  res.status(201).json({ success: true, data });
});

const workerRemovePhoto = handle('workerRemovePhoto', async (req, res) => {
  const data = await homeServiceModel.removeWorkerPhoto(idParam(req), actor(req), req.body?.slot, req.body?.url);
  res.json({ success: true, data });
});

module.exports = {
  getSettings: getSettingsHandler,
  updateSettings,
  technicians,
  updateTechnician,
  itemsCatalog,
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
  create,
  evaluate,
  setPrice,
  confirm,
  schedule,
  details,
  cancel,
  notes,
  costs,
  registerPayment,
  staffAddItem,
  decideItem,
  staffVoidItem,
  voidPayment,
  reports,
  workerList,
  workerCounters,
  workerDetail,
  workerAccept,
  workerReturn,
  workerConfirmAttention,
  workerOnTheWay,
  workerArrived,
  workerStart,
  workerFinish,
  workerAddItem,
  workerVoidItem,
  workerAddPhoto,
  workerRemovePhoto
};
