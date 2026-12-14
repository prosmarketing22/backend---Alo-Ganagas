// ============================================================
// SERVICIOS A DOMICILIO - Avisos en tiempo real y push
//
// - Nueva solicitud: Gerencia y Base reciben la alerta con sonido (misma ventana
//   que las solicitudes de mantenimiento) + notificación en la campana.
// - Cambios de estado: el cliente recibe la notificación (push + campana) con el
//   estado de su solicitud; el trabajador, cuando se le asigna o se le quita.
// - Evento 'home_service_changed' para refrescar al instante las pantallas de
//   Gerencia, Base, el trabajador y el cliente.
//
// Nunca bloquea ni hace fallar la operación: los errores solo se registran.
// Toda notificación individual pasa por notificationService.create (emite el socket).
// ============================================================

const pool = require('../config/db');
const notificationModel = require('../models/notificationModel');
const notificationService = require('./notificationService');
const socketService = require('./socketService');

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
    SELECT r.id, r.code, r.status, r.customer_id, r.worker_id, r.cleaning_type_label, r.kitchen_type_label,
           r.address, r.district, r.cancel_reason,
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
  if (!info.scheduled_date) return '';
  const slot = info.scheduled_slot_label ? ` · ${info.scheduled_slot_label.split(' (')[0]}` : '';
  const time = info.scheduled_time ? ` ${info.scheduled_time}` : '';
  return `${formatDateEs(info.scheduled_date)}${slot}${time}`;
};

/** Refresca las pantallas abiertas de todos los involucrados */
const emitChanged = async (info, extraUserIds = []) => {
  try {
    const staff = await getStaffIds();
    const ids = new Set([...staff, info.customer_user_id, info.worker_id, ...extraUserIds].filter(Boolean));
    socketService.emitToUsers([...ids], CHANGED_EVENT, { id: info.id, code: info.code, status: info.status });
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

/** Nueva solicitud desde la App: alerta con sonido a Gerencia y Base */
const newRequest = async (requestId) => {
  try {
    const info = await getInfo(requestId);
    if (!info) return;
    const staff = await getStaffIds();
    const title = 'Nueva solicitud de Lavado de Cocina';
    const priceText = info.final_price !== null ? ` · ${formatMoney(info.final_price)}` : ' · por cotizar';
    const message = `${info.customer_name} solicitó ${info.cleaning_type_label} (${info.kitchen_type_label}) para el ${formatDateEs(info.preferred_date)}${priceText} - ${info.code}`;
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
            description: `${info.cleaning_type_label} · ${info.kitchen_type_label} · ${formatDateEs(info.preferred_date)} (${(info.preferred_slot_label || '').split(' (')[0]})${priceText}`,
            heading: 'Solicitud de Lavado de Cocina',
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
 * Cambio hecho por Gerencia / Base o por el trabajador.
 * @param {number} requestId
 * @param {string} action  EVALUACION | PRECIO | CONFIRMADO | PROGRAMADO | CANCELADO | EN_CAMINO | EN_PROCESO | FINALIZADO | PAGO | NOTAS
 * @param {object} context Resultado de la operación (previousWorkerId, workerChanged, etc.)
 * @param {number} actorId Usuario que hizo el cambio
 */
const changed = async (requestId, action, context = {}, actorId = null) => {
  try {
    const info = await getInfo(requestId);
    if (!info) return;
    const code = info.code;
    const customerId = info.customer_user_id;

    switch (action) {
      case 'EVALUACION':
        await notifyUser(customerId, 'Estamos revisando tu solicitud', `Tu solicitud de lavado de cocina ${code} está en evaluación. Te contactaremos para coordinar el precio y la fecha.`, info.id, actorId);
        break;
      case 'PRECIO':
        if (context.status === 'EN_EVALUACION') {
          await notifyUser(customerId, 'Precio de tu lavado de cocina', `El precio de tu servicio ${code} es ${formatMoney(context.price)}. Acéptalo desde la App o confírmalo con nosotros.`, info.id, actorId);
        } else if (context.priceChanged && info.status !== 'FINALIZADO') {
          await notifyUser(customerId, 'Precio actualizado', `El precio de tu servicio ${code} ahora es ${formatMoney(context.price)}.`, info.id, actorId);
        }
        break;
      case 'CONFIRMADO':
        await notifyUser(customerId, 'Servicio confirmado', `Confirmamos tu lavado de cocina ${code} por ${formatMoney(info.final_price)}. Pronto te diremos la fecha y el trabajador asignado.`, info.id, actorId);
        break;
      case 'ACEPTADO_CLIENTE':
        await notifyStaff('Cliente aceptó el precio', `${info.customer_name} aceptó ${formatMoney(info.final_price)} para el lavado ${code}. Ya puedes programarlo y asignar al trabajador.`, info.id, actorId);
        break;
      case 'PROGRAMADO': {
        const when = scheduleText(info);
        if (context.workerChanged && context.previousWorkerId) {
          await notifyUser(context.previousWorkerId, 'Servicio reasignado', `El lavado de cocina ${code} ya no está a tu cargo.`, info.id, actorId);
        }
        if (context.workerChanged && info.worker_id) {
          await notifyUser(info.worker_id, 'Nuevo servicio asignado', `Lavado de cocina ${code} · ${info.customer_name} · ${when}. Dirección: ${[info.address, info.district].filter(Boolean).join(' - ')}`, info.id, actorId);
        } else if (!context.workerChanged && info.worker_id && context.scheduleChanged) {
          await notifyUser(info.worker_id, 'Servicio reprogramado', `El lavado de cocina ${code} de ${info.customer_name} ahora es el ${when}.`, info.id, actorId);
        }
        if (info.worker_id && (context.workerChanged || context.scheduleChanged)) {
          await notifyUser(customerId, 'Servicio programado', `Tu lavado de cocina ${code} está programado para el ${when}. Te atenderá ${info.worker_name}.`, info.id, actorId);
        } else if (!info.worker_id && context.scheduleChanged) {
          await notifyUser(customerId, 'Servicio programado', `Tu lavado de cocina ${code} está programado para el ${when}.`, info.id, actorId);
        }
        await emitChanged(info, [context.previousWorkerId]);
        return;
      }
      case 'CANCELADO':
        if (context.byCustomer) {
          await notifyStaff('Solicitud cancelada por el cliente', `${info.customer_name} canceló el lavado de cocina ${code}. ${info.cancel_reason || ''}`.trim(), info.id, actorId);
        } else {
          await notifyUser(customerId, 'Servicio cancelado', `Tu solicitud de lavado de cocina ${code} fue cancelada. Motivo: ${context.reason || info.cancel_reason || '—'}`, info.id, actorId);
          if (context.workerId) {
            await notifyUser(context.workerId, 'Servicio cancelado', `El lavado de cocina ${code} de ${info.customer_name} fue cancelado.`, info.id, actorId);
          }
        }
        await emitChanged(info, [context.workerId]);
        return;
      case 'EN_CAMINO':
        await notifyUser(customerId, 'Tu trabajador va en camino', `${info.worker_name || 'Nuestro trabajador'} va en camino para tu lavado de cocina ${code}.`, info.id, actorId);
        break;
      case 'EN_PROCESO':
        await notifyUser(customerId, 'Servicio iniciado', `Empezó el lavado de tu cocina (${code}).`, info.id, actorId);
        break;
      case 'FINALIZADO':
        await notifyUser(customerId, 'Servicio finalizado', `¡Listo! Terminamos el lavado de tu cocina (${code}). Puedes ver las fotos del antes y después en la App.`, info.id, actorId);
        await notifyStaff('Lavado de cocina finalizado', `${info.worker_name || 'El trabajador'} finalizó ${code} de ${info.customer_name}${context.payment ? ` · cobró ${formatMoney(context.payment.amount)} (${context.payment.method})` : ' · pago pendiente'}.`, info.id, actorId);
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
