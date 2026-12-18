// ============================================================
// SERVICIOS A DOMICILIO - Avisos en tiempo real y push
//
// - Nueva solicitud desde la App: Gerencia y Base reciben la alerta con sonido (misma
//   ventana que las solicitudes de mantenimiento) + notificación en la campana.
// - Servicio publicado: los repartidores habilitados para ese tipo reciben el aviso
//   «Nuevo servicio disponible» (campana + push) y su lista se refresca al instante.
// - Servicio aceptado / devuelto / aprobaciones: Gerencia y Base reciben el aviso.
// - Cambios de estado: el cliente recibe la notificación (push + campana) con el estado
//   de su servicio; el repartidor, cuando se le asigna, se le quita o se le responde.
// - Evento 'home_service_changed' para refrescar al instante las pantallas de Gerencia,
//   Base, los repartidores y el cliente.
//
// Nunca bloquea ni hace fallar la operación: los errores solo se registran.
// Toda notificación individual pasa por notificationService.create (emite el socket).
// ============================================================

const pool = require('../config/db');
const notificationModel = require('../models/notificationModel');
const notificationService = require('./notificationService');
const socketService = require('./socketService');
const { kindLabel, kindNoun, formatMinutes, timeToMinutes } = require('../models/homeServiceShared');
const { enabledWorkerIds } = require('../models/homeServiceAvailability');

// notifications.notification_type es un ENUM: se usa el valor existente MANTENIMIENTO
// (servicios del hogar) y se distingue por reference_type = 'home_service'.
const NOTIFICATION_TYPE = 'MANTENIMIENTO';
const REFERENCE_TYPE = 'home_service';
const CHANGED_EVENT = 'home_service_changed';

const formatDateEs = (dateStr) => (dateStr ? String(dateStr).slice(0, 10).split('-').reverse().join('/') : '');
const formatMoney = (n) => `S/ ${Number(n || 0).toFixed(2)}`;

const getStaffIds = async () => {
  const { rows } = await pool.query(`
    SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
    WHERE r.code IN ('GERENTE', 'BASE') AND u.status = 'active'
  `);
  return rows.map((r) => r.id);
};

/** Datos mínimos para armar los mensajes */
const getInfo = async (requestId) => {
  const { rows } = await pool.query(`
    SELECT r.id, r.code, r.status, r.service_kind, r.origin, r.customer_id, r.worker_id,
           r.cleaning_type_label, r.kitchen_type_label, r.work_type_label, r.service_zone, r.is_published,
           r.address, r.district, r.cancel_reason, r.last_return_reason,
           to_char(r.preferred_date, 'YYYY-MM-DD') AS preferred_date, r.preferred_slot_label,
           to_char(r.scheduled_date, 'YYYY-MM-DD') AS scheduled_date, r.scheduled_slot_label,
           to_char(r.scheduled_time, 'HH24:MI') AS scheduled_time,
           COALESCE(r.agreed_price, r.estimated_price) AS final_price, r.agreed_price, r.requires_quote,
           c.user_id AS customer_user_id, cu.full_name AS customer_name,
           w.full_name AS worker_name
    FROM home_service_requests r
    JOIN customers c ON c.id = r.customer_id
    JOIN users cu ON cu.id = c.user_id
    LEFT JOIN users w ON w.id = r.worker_id
    WHERE r.id = $1
  `, [requestId]);
  return rows[0] || null;
};

const scheduleText = (info) => {
  const date = info.scheduled_date || info.preferred_date;
  if (!date) return '';
  const slotName = info.scheduled_slot_label ? info.scheduled_slot_label.split(' (')[0] : '';
  const slot = slotName && !slotName.startsWith('Hora ') ? ` · ${slotName}` : '';
  const time = info.scheduled_time ? ` ${formatMinutes(timeToMinutes(info.scheduled_time))}` : '';
  return `${formatDateEs(date)}${slot}${time}`;
};

const workText = (info) => (info.service_kind === 'MANTENIMIENTO_REPARACION'
  ? (info.work_type_label || 'Mantenimiento y reparación')
  : [info.cleaning_type_label, info.kitchen_type_label].filter(Boolean).join(' · '));

const addressText = (info) => [info.address, info.district].filter(Boolean).join(' - ');

/** Refresca las pantallas abiertas de todos los involucrados */
const emitChanged = async (info, extraUserIds = [], { toWorkers = false } = {}) => {
  try {
    const staff = await getStaffIds();
    const workers = toWorkers ? await enabledWorkerIds(info.service_kind) : [];
    const ids = new Set([...staff, info.customer_user_id, info.worker_id, ...workers, ...extraUserIds].filter(Boolean));
    socketService.emitToUsers([...ids], CHANGED_EVENT, {
      id: info.id,
      code: info.code,
      status: info.status,
      worker_id: info.worker_id || null,
      is_published: info.is_published
    });
  } catch (error) {
    console.error('[home-service] No se pudo emitir el cambio:', error.message);
  }
};

const notifyUser = (userId, title, message, requestId, actorId = null) =>
  notificationService.create({
    user_id: userId,
    title,
    message,
    notification_type: NOTIFICATION_TYPE,
    reference_id: requestId,
    reference_type: REFERENCE_TYPE
  }, actorId);

const notifyStaff = async (title, message, requestId, actorId = null) => {
  const staff = await getStaffIds();
  for (const id of staff) {
    if (id === actorId) continue;
    await notifyUser(id, title, message, requestId, actorId);
  }
};

/** Aviso a los repartidores habilitados: hay un servicio disponible para aceptar */
const notifyAvailable = async (info, actorId) => {
  const workers = await enabledWorkerIds(info.service_kind);
  const zone = info.service_zone || info.district;
  const message = `${kindLabel(info.service_kind)} ${info.code} · ${scheduleText(info)}${zone ? ` · ${zone}` : ''}. Revísalo y acéptalo desde Servicios.`;
  for (const id of workers) {
    if (id === actorId) continue;
    try {
      await notifyUser(id, 'Nuevo servicio disponible', message, info.id, actorId);
    } catch (error) {
      console.error(`[home-service] Error avisando al repartidor ${id}:`, error.message);
    }
  }
};

/** Nueva solicitud desde la App: alerta con sonido a Gerencia y Base */
const newRequest = async (requestId) => {
  try {
    const info = await getInfo(requestId);
    if (!info) return;
    const staff = await getStaffIds();
    const title = `Nueva solicitud de ${kindLabel(info.service_kind)}`;
    const priceText = info.final_price !== null ? ` · ${formatMoney(info.final_price)}` : ' · por cotizar';
    const message = `${info.customer_name} solicitó ${workText(info)} para el ${formatDateEs(info.preferred_date)}${priceText} - ${info.code}`;
    for (const userId of staff) {
      try {
        const notification = await notificationModel.create({
          user_id: userId,
          title,
          message,
          notification_type: NOTIFICATION_TYPE,
          reference_id: info.id,
          reference_type: REFERENCE_TYPE
        });
        if (!notification) continue;
        socketService.emitToUser(userId, 'new_maintenance_alert', {
          notification: {
            id: notification.id,
            title: notification.title,
            message: notification.message,
            notification_type: NOTIFICATION_TYPE,
            reference_id: info.id,
            request_number: info.code,
            customer_name: info.customer_name,
            description: `${workText(info)} · ${formatDateEs(info.preferred_date)} (${(info.preferred_slot_label || '').split(' (')[0]})${priceText}`,
            heading: `Solicitud de ${kindLabel(info.service_kind)}`,
            link: `/home-services?id=${info.id}`,
            created_at: new Date().toISOString(),
            is_read: false
          },
          sound: true
        });
        const unread = await notificationModel.getUnreadCount(userId);
        socketService.emitUnreadCountUpdate(userId, unread);
      } catch (userError) {
        console.error(`[home-service] Error avisando al usuario ${userId}:`, userError.message);
      }
    }
    await emitChanged(info);
  } catch (error) {
    console.error('[home-service] Error en aviso de nueva solicitud:', error);
  }
};

/**
 * Cambio hecho por Gerencia / Base, el repartidor o el cliente.
 * @param {number} requestId
 * @param {string} action  GENERADO | EVALUACION | PRECIO | CONFIRMADO | ACEPTADO_CLIENTE | PROGRAMADO | CANCELADO
 *                         | ACEPTADO_TRABAJADOR | DEVUELTO | ATENCION | EN_CAMINO | EN_DOMICILIO | EN_PROCESO
 *                         | FINALIZADO | APROBACION_SOLICITADA | APROBACION_RESUELTA | INSUMO | DATOS | PAGO | NOTAS
 * @param {object} context Resultado de la operación (previousWorkerId, workerChanged, etc.)
 * @param {number} actorId Usuario que hizo el cambio
 */
const changed = async (requestId, action, context = {}, actorId = null) => {
  try {
    const info = await getInfo(requestId);
    if (!info) return;
    const code = info.code;
    const customerId = info.customer_user_id;
    const noun = kindNoun(info.service_kind);
    const when = scheduleText(info);

    switch (action) {
      case 'GENERADO': {
        // Servicio generado por Gerencia/Base para un cliente ya coordinado
        if (info.worker_id) {
          await notifyUser(info.worker_id, 'Nuevo servicio asignado', `${kindLabel(info.service_kind)} ${code} · ${info.customer_name} · ${when}. Dirección: ${addressText(info)}`, info.id, actorId);
          await notifyUser(customerId, 'Servicio programado', `Tu ${noun} ${code} está programado para el ${when}. Te atenderá ${info.worker_name}.`, info.id, actorId);
        } else {
          await notifyUser(customerId, 'Servicio registrado', `Registramos tu ${noun} ${code} para el ${when}. Te avisaremos quién te atenderá.`, info.id, actorId);
        }
        if (context.published) await notifyAvailable(info, actorId);
        await emitChanged(info, [], { toWorkers: Boolean(context.published) });
        return;
      }
      case 'EVALUACION':
        await notifyUser(customerId, 'Estamos revisando tu solicitud', `Tu solicitud de ${noun} ${code} está en evaluación. Te contactaremos para coordinar el precio y la fecha.`, info.id, actorId);
        break;
      case 'PRECIO':
        if (context.status === 'EN_EVALUACION') {
          await notifyUser(customerId, `Precio de tu ${noun}`, `El precio de tu servicio ${code} es ${formatMoney(context.price)}. Acéptalo desde la App o confírmalo con nosotros.`, info.id, actorId);
        } else if (context.priceChanged && info.status !== 'FINALIZADO') {
          await notifyUser(customerId, 'Precio actualizado', `El precio de tu servicio ${code} ahora es ${formatMoney(context.price)}.`, info.id, actorId);
        }
        break;
      case 'CONFIRMADO':
        await notifyUser(customerId, 'Servicio confirmado', `Confirmamos tu ${noun} ${code} por ${formatMoney(info.final_price)}. Pronto te diremos la fecha y quién te atenderá.`, info.id, actorId);
        break;
      case 'ACEPTADO_CLIENTE':
        await notifyStaff('Cliente aceptó el precio', `${info.customer_name} aceptó ${formatMoney(info.final_price)} para el servicio ${code}. Ya puedes programarlo y asignarlo o publicarlo.`, info.id, actorId);
        break;
      case 'PROGRAMADO': {
        if (context.workerChanged && context.previousWorkerId) {
          await notifyUser(context.previousWorkerId, 'Servicio reasignado', `El servicio ${code} (${noun}) ya no está a tu cargo.`, info.id, actorId);
        }
        if (context.workerChanged && info.worker_id) {
          await notifyUser(info.worker_id, 'Nuevo servicio asignado', `${kindLabel(info.service_kind)} ${code} · ${info.customer_name} · ${when}. Dirección: ${addressText(info)}`, info.id, actorId);
        } else if (!context.workerChanged && info.worker_id && context.scheduleChanged) {
          await notifyUser(info.worker_id, 'Servicio reprogramado', `El servicio ${code} de ${info.customer_name} ahora es el ${when}.`, info.id, actorId);
        }
        if (info.worker_id && (context.workerChanged || context.scheduleChanged)) {
          await notifyUser(customerId, 'Servicio programado', `Tu ${noun} ${code} está programado para el ${when}. Te atenderá ${info.worker_name}.`, info.id, actorId);
        } else if (!info.worker_id && context.scheduleChanged) {
          await notifyUser(customerId, 'Servicio programado', `Tu ${noun} ${code} está programado para el ${when}.`, info.id, actorId);
        }
        if (context.publishedNow) await notifyAvailable(info, actorId);
        await emitChanged(info, [context.previousWorkerId], { toWorkers: Boolean(context.published || context.unpublished || context.publishedNow) });
        return;
      }
      case 'CANCELADO':
        if (context.byCustomer) {
          await notifyStaff('Solicitud cancelada por el cliente', `${info.customer_name} canceló el servicio ${code} (${noun}). ${info.cancel_reason || ''}`.trim(), info.id, actorId);
        } else {
          await notifyUser(customerId, 'Servicio cancelado', `Tu ${noun} ${code} fue cancelado. Motivo: ${context.reason || info.cancel_reason || '—'}`, info.id, actorId);
          if (context.workerId) {
            await notifyUser(context.workerId, 'Servicio cancelado', `El servicio ${code} de ${info.customer_name} fue cancelado.`, info.id, actorId);
          }
        }
        await emitChanged(info, [context.workerId], { toWorkers: Boolean(context.wasPublished) });
        return;
      case 'ACEPTADO_TRABAJADOR':
        await notifyStaff('Servicio aceptado', `${info.worker_name || 'Un repartidor'} aceptó el servicio ${code} (${kindLabel(info.service_kind)}) de ${info.customer_name} · ${when}.`, info.id, actorId);
        await notifyUser(customerId, 'Servicio asignado', `Tu ${noun} ${code} está programado para el ${when}. Te atenderá ${info.worker_name}.`, info.id, actorId);
        await emitChanged(info, [], { toWorkers: true });
        return;
      case 'DEVUELTO':
        await notifyStaff('Servicio devuelto por el repartidor', `${context.workerName || 'El repartidor'} devolvió el servicio ${code} de ${info.customer_name} (${when}). Motivo: ${context.reason || info.last_return_reason || '—'}. Reasígnalo o publícalo.`, info.id, actorId);
        await emitChanged(info, [context.workerId]);
        return;
      case 'ATENCION':
        await emitChanged(info);
        return;
      case 'EN_CAMINO':
        await notifyUser(customerId, info.service_kind === 'MANTENIMIENTO_REPARACION' ? 'Tu técnico va en camino' : 'Tu trabajador va en camino', `${info.worker_name || 'Nuestro técnico'} va en camino para tu ${noun} ${code}.`, info.id, actorId);
        break;
      case 'EN_DOMICILIO':
        await notifyUser(customerId, 'Llegamos a tu domicilio', `${info.worker_name || 'Nuestro técnico'} llegó a tu domicilio para el servicio ${code}.`, info.id, actorId);
        break;
      case 'EN_PROCESO':
        await notifyUser(customerId, 'Servicio iniciado', `Empezó tu ${noun} (${code}).`, info.id, actorId);
        break;
      case 'FINALIZADO':
        await notifyUser(customerId, 'Servicio finalizado', `¡Listo! Terminamos tu ${noun} (${code}). Puedes ver las fotos del antes y después en la App.`, info.id, actorId);
        await notifyStaff(`${kindLabel(info.service_kind)} finalizado`, `${info.worker_name || 'El repartidor'} finalizó ${code} de ${info.customer_name}${context.payment ? ` · cobró ${formatMoney(context.payment.amount)} (${context.payment.method})` : ' · pago pendiente'}.`, info.id, actorId);
        break;
      case 'APROBACION_SOLICITADA':
        await notifyStaff('Aprobación solicitada', `${info.worker_name || 'El repartidor'} pide aprobar ${context.itemName || 'un producto'} (${formatMoney(context.itemCost)}) en el servicio ${code}${context.note ? `: ${context.note}` : ''}.`, info.id, actorId);
        break;
      case 'APROBACION_RESUELTA':
        if (context.workerId) {
          await notifyUser(context.workerId, context.approved ? 'Producto aprobado' : 'Producto rechazado', `${context.approved ? 'Aprobado' : 'Rechazado'}: ${context.itemName || 'producto'} en el servicio ${code}${context.note ? `. ${context.note}` : ''}.`, info.id, actorId);
        }
        break;
      case 'DATOS':
        if (info.worker_id && context.notifyWorker) {
          await notifyUser(info.worker_id, 'Servicio actualizado', `La oficina actualizó los datos del servicio ${code} de ${info.customer_name}.`, info.id, actorId);
        }
        break;
      default:
        break;
    }
    await emitChanged(info);
  } catch (error) {
    console.error(`[home-service] Error en aviso (${action}):`, error);
  }
};

module.exports = { newRequest, changed, CHANGED_EVENT };
