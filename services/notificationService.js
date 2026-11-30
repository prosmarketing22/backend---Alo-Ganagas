/**
 * Servicio de Notificaciones
 * Maneja la creacion automatica de notificaciones para usuarios
 * Incluye notificaciones en tiempo real via WebSocket
 */

const notificationModel = require('../models/notificationModel');
const pool = require('../config/db');
const socketService = require('./socketService');
const customerServiceModel = require('../models/customerServiceModel');

/**
 * Notificar cambio de estado de pedido
 */
const notifyOrderStatus = async (order) => {
  try {
    // Obtener user_id del cliente
    const customerQuery = `
      SELECT user_id FROM customers WHERE id = $1
    `;
    const customerResult = await pool.query(customerQuery, [order.customer_id]);

    if (!customerResult.rows[0]) {
      return null;
    }

    const userId = customerResult.rows[0].user_id;

    let title = '';
    let message = '';

    switch (order.order_status) {
      case 'CONFIRMADO':
        if (order.scheduled_at) {
          title = 'Pedido Programado';
          message = `Tu pedido ${order.order_number} quedó programado para el ` +
            `${customerServiceModel.formatScheduledShort(order.scheduled_at)}. Te avisaremos cuando esté en camino.`;
        } else {
          title = 'Pedido Confirmado';
          message = `Tu pedido ${order.order_number} ha sido confirmado y está siendo preparado.`;
        }
        break;
      case 'EN_CAMINO':
        title = 'Pedido en Camino';
        message = `Tu pedido ${order.order_number} está en camino. Pronto llegará a tu domicilio.`;
        break;
      case 'ENTREGADO':
        title = 'Pedido Entregado';
        message = `Tu pedido ${order.order_number} ha sido entregado exitosamente. ¡Gracias por tu preferencia!`;
        break;
      case 'CANCELADO':
        title = 'Pedido Cancelado';
        message = `Tu pedido ${order.order_number} ha sido cancelado.`;
        break;
      default:
        return null;
    }

    // Usa create() local (Ruta A): persiste, dispara push FCM y ADEMAS emite
    // por WebSocket (new_notification + unread_count_update) para que la campana
    // se actualice en vivo en el cliente.
    return await create({
      user_id: userId,
      title,
      message,
      notification_type: 'PEDIDO',
      reference_id: order.id,
      reference_type: 'order'
    });
  } catch (error) {
    console.error('Error en notifyOrderStatus:', error);
    return null;
  }
};

/**
 * Notificar movimiento de GANAGAS
 */
const notifyGanagasMovement = async (movement, userId) => {
  try {
    let title = '';
    let message = '';

    if (movement.amount > 0) {
      title = 'Has ganado GANAGAS';
      message = `Se han agregado S/${movement.amount.toFixed(2)} a tu saldo GANAGAS. ${movement.description}`;
    } else {
      title = 'Has usado GANAGAS';
      message = `Se han descontado S/${Math.abs(movement.amount).toFixed(2)} de tu saldo GANAGAS. ${movement.description}`;
    }

    return await create({
      user_id: userId,
      title,
      message,
      notification_type: 'GANAGAS',
      reference_id: movement.id,
      reference_type: 'ganagas_movement'
    });
  } catch (error) {
    console.error('Error en notifyGanagasMovement:', error);
    return null;
  }
};

/**
 * Notificar que mantenimiento esta disponible
 */
const notifyMaintenanceAvailable = async (customerId) => {
  try {
    const customerQuery = `
      SELECT user_id FROM customers WHERE id = $1
    `;
    const customerResult = await pool.query(customerQuery, [customerId]);

    if (!customerResult.rows[0]) {
      return null;
    }

    const userId = customerResult.rows[0].user_id;

    return await create({
      user_id: userId,
      title: 'Mantenimiento Disponible',
      message: 'Ya puedes solicitar el mantenimiento gratuito de tu balón. ¡Agenda tu cita ahora!',
      notification_type: 'MANTENIMIENTO',
      reference_id: customerId,
      reference_type: 'customer'
    });
  } catch (error) {
    console.error('Error en notifyMaintenanceAvailable:', error);
    return null;
  }
};

/**
 * Notificar cumpleaños
 */
const notifyBirthday = async (userId) => {
  try {
    return await create({
      user_id: userId,
      title: 'Feliz Cumpleaños',
      message: '¡Feliz cumpleaños de parte de todo el equipo de Alo Ganagas! Hemos agregado un bono especial a tu cuenta.',
      notification_type: 'CUMPLEAÑOS',
      reference_id: null,
      reference_type: null
    });
  } catch (error) {
    console.error('Error en notifyBirthday:', error);
    return null;
  }
};

/**
 * Notificar actividad de referidos
 */
const notifyReferralActivity = async (userId, message) => {
  try {
    return await create({
      user_id: userId,
      title: 'Actividad en tus Referidos',
      message,
      notification_type: 'REFERIDO',
      reference_id: null,
      reference_type: null
    });
  } catch (error) {
    console.error('Error en notifyReferralActivity:', error);
    return null;
  }
};

/**
 * Notificar alerta general
 */
const notifyAlert = async (userId, title, message) => {
  try {
    return await create({
      user_id: userId,
      title,
      message,
      notification_type: 'ALERTA',
      reference_id: null,
      reference_type: null
    });
  } catch (error) {
    console.error('Error en notifyAlert:', error);
    return null;
  }
};

/**
 * Notificar sistema (mensajes generales)
 */
const notifySystem = async (userId, title, message) => {
  try {
    return await create({
      user_id: userId,
      title,
      message,
      notification_type: 'SISTEMA',
      reference_id: null,
      reference_type: null
    });
  } catch (error) {
    console.error('Error en notifySystem:', error);
    return null;
  }
};

/**
 * Crear notificacion y emitir por WebSocket
 * Esta funcion es la principal para crear notificaciones con soporte en tiempo real
 * @param {Object} data - Datos de la notificacion
 * @param {number} userId - ID del usuario que crea (para auditoria)
 */
const create = async (data, userId = null) => {
  try {
    // Crear notificacion en base de datos
    const notification = await notificationModel.create(data);

    if (!notification) {
      console.error('Error: No se pudo crear la notificacion');
      return null;
    }

    // Emitir por WebSocket si es urgente (llegada de pedido)
    if (data.is_urgent) {
      socketService.emitArrivalNotification(notification, data.user_id);
    } else {
      // Emitir notificacion normal
      socketService.emitNotification(notification, data.user_id);
    }

    // Actualizar contador de no leidas via WebSocket
    try {
      const unreadCount = await notificationModel.getUnreadCount(data.user_id);
      socketService.emitUnreadCountUpdate(data.user_id, unreadCount);
    } catch (countErr) {
      console.error('Error actualizando contador:', countErr);
    }

    return notification;
  } catch (error) {
    console.error('Error en create notification:', error);
    return null;
  }
};

/**
 * Notificar al cliente que se le asigno un repartidor a su pedido.
 * Crea la notificacion en BD (lo que dispara push FCM via notificationModel.create)
 * y emite por WebSocket para apps en foreground.
 * @param {Object} order - Datos del pedido (debe incluir id, order_number, customer_id, deliverer_id)
 */
const notifyOrderAssigned = async (order) => {
  try {
    if (!order?.customer_id || !order?.deliverer_id) {
      console.error('[notifyOrderAssigned] customer_id o deliverer_id faltante');
      return null;
    }

    // Obtener user_id del cliente y nombre del repartidor en una sola consulta
    const infoQuery = `
      SELECT
        c.user_id AS customer_user_id,
        ud.full_name AS deliverer_name
      FROM customers c
      JOIN users ud ON ud.id = $2
      WHERE c.id = $1
    `;
    const infoResult = await pool.query(infoQuery, [order.customer_id, order.deliverer_id]);

    if (!infoResult.rows[0] || !infoResult.rows[0].customer_user_id) {
      console.error('[notifyOrderAssigned] No se encontro customer_user_id o deliverer');
      return null;
    }

    const { customer_user_id, deliverer_name } = infoResult.rows[0];

    return await create({
      user_id: customer_user_id,
      title: 'Repartidor Asignado',
      message: `Tu pedido ${order.order_number} fue asignado al repartidor ${deliverer_name}. Pronto saldra hacia tu domicilio.`,
      notification_type: 'PEDIDO',
      reference_id: order.id,
      reference_type: 'order'
    });
  } catch (error) {
    console.error('Error en notifyOrderAssigned:', error);
    return null;
  }
};

/**
 * Avisar al repartidor que Gerencia/Base le asignó un pedido (push FCM + WebSocket),
 * para que lo vea al instante en "Mis Entregas" y, si es programado, en su agenda.
 * @param {Object} order - Pedido asignado (id, order_number, customer_id, deliverer_id, scheduled_at)
 */
const notifyDelivererAssigned = async (order) => {
  try {
    if (!order?.deliverer_id) return null;

    const infoResult = await pool.query(
      `SELECT u.full_name AS customer_name
         FROM customers c
         JOIN users u ON u.id = c.user_id
        WHERE c.id = $1`,
      [order.customer_id]
    );
    const customerName = infoResult.rows[0]?.customer_name || 'Cliente';
    const address = order.delivery_address ? ` - ${order.delivery_address}` : '';

    const scheduledText = order.scheduled_at
      ? customerServiceModel.formatScheduledShort(order.scheduled_at)
      : null;

    return await create({
      user_id: order.deliverer_id,
      title: scheduledText ? 'Pedido Programado Asignado' : 'Nuevo Pedido Asignado',
      message: scheduledText
        ? `Se te asignó el pedido ${order.order_number} para entregar el ${scheduledText}. Cliente: ${customerName}${address}`
        : `Se te asignó el pedido ${order.order_number}. Cliente: ${customerName}${address}`,
      notification_type: 'PEDIDO',
      reference_id: order.id,
      reference_type: 'order'
    });
  } catch (error) {
    console.error('Error en notifyDelivererAssigned:', error);
    return null;
  }
};

/**
 * Notificar llegada del repartidor al cliente
 * Envia notificacion visual y sonora en tiempo real
 * @param {Object} order - Datos del pedido con customer_user_id
 */
const notifyArrival = async (order) => {
  try {
    // Verificar que tenemos el user_id del cliente
    if (!order.customer_user_id) {
      console.error('Error: order.customer_user_id no definido');
      return null;
    }

    // Emitir evento especial de llegada (redundante pero asegura entrega)
    const arrivalData = {
      type: 'ARRIVAL',
      order_id: order.id,
      order_number: order.order_number,
      customer_name: order.customer_name,
      timestamp: new Date().toISOString()
    };

    socketService.emitToUser(order.customer_user_id, 'delivery_arrived', arrivalData);

    console.log(`[Notification] Llegada notificada a usuario ${order.customer_user_id} para pedido ${order.order_number}`);

    return true;
  } catch (error) {
    console.error('Error en notifyArrival:', error);
    return null;
  }
};

/**
 * Notificar a usuarios staff (GERENTE, BASE) sobre un nuevo pedido creado
 * Consulta dinamica a la tabla roles para obtener los usuarios destino
 * @param {Object} order - Datos del pedido creado
 * @param {number} creatorUserId - ID del usuario que creo el pedido (para excluirlo)
 */
const notifyNewOrderToStaff = async (order, creatorUserId) => {
  try {
    // Obtener nombre del cliente
    const customerQuery = `
      SELECT u.full_name FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `;
    const customerResult = await pool.query(customerQuery, [order.customer_id]);
    const customerName = customerResult.rows[0]?.full_name || 'Cliente';

    // Consulta dinamica: obtener usuarios staff activos (GERENTE, BASE y REPARTIDOR) excluyendo al creador
    const staffQuery = `
      SELECT u.id FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE r.code IN ('GERENTE', 'BASE', 'REPARTIDOR')
        AND u.status = 'active'
        AND u.id != $1
    `;
    const staffResult = await pool.query(staffQuery, [creatorUserId || 0]);
    const staffUsers = staffResult.rows;

    if (staffUsers.length === 0) return;

    // Pedido programado por el cliente: indicar fecha/hora de entrega
    const scheduledText = order.scheduled_at
      ? customerServiceModel.formatScheduledShort(order.scheduled_at)
      : null;
    const title = scheduledText ? 'Nuevo Pedido Programado' : 'Nuevo Pedido';
    const message = scheduledText
      ? `Se ha programado el pedido ${order.order_number} para el ${scheduledText} - Cliente: ${customerName}`
      : `Se ha creado el pedido ${order.order_number} - Cliente: ${customerName}`;

    // Crear notificacion y emitir alerta con sonido para cada usuario staff
    for (const staffUser of staffUsers) {
      try {
        const notification = await notificationModel.create({
          user_id: staffUser.id,
          title,
          message,
          notification_type: 'PEDIDO',
          reference_id: order.id,
          reference_type: 'order'
        });

        if (notification) {
          // Emitir alerta especifica de nuevo pedido (con sonido)
          socketService.emitToUser(staffUser.id, 'new_order_alert', {
            notification: {
              id: notification.id,
              title: notification.title,
              message: notification.message,
              notification_type: 'PEDIDO',
              reference_id: order.id,
              order_number: order.order_number,
              customer_name: customerName,
              created_at: new Date().toISOString()
            },
            sound: true
          });

          // Actualizar contador de no leidas
          const unreadCount = await notificationModel.getUnreadCount(staffUser.id);
          socketService.emitUnreadCountUpdate(staffUser.id, unreadCount);
        }
      } catch (userErr) {
        console.error(`Error notificando a usuario staff ${staffUser.id}:`, userErr);
      }
    }

    console.log(`[Notification] Nuevo pedido ${order.order_number} notificado a ${staffUsers.length} usuarios staff`);
  } catch (error) {
    console.error('Error en notifyNewOrderToStaff:', error);
  }
};

/**
 * Notificar a usuarios staff (GERENTE, BASE, REPARTIDOR) sobre una nueva solicitud de mantenimiento
 * Funciona igual que notifyNewOrderToStaff pero para solicitudes de mantenimiento
 * @param {Object} request - Datos de la solicitud de mantenimiento
 * @param {number} customerId - ID del cliente que solicita
 */
const notifyNewMaintenanceRequestToStaff = async (request, customerId) => {
  try {
    // Obtener nombre del cliente
    const customerQuery = `
      SELECT u.full_name FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `;
    const customerResult = await pool.query(customerQuery, [customerId]);
    const customerName = customerResult.rows[0]?.full_name || 'Cliente';

    // Consulta dinamica: obtener usuarios staff activos (GERENTE, BASE y REPARTIDOR)
    const staffQuery = `
      SELECT u.id FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE r.code IN ('GERENTE', 'BASE', 'REPARTIDOR')
        AND u.status = 'active'
    `;
    const staffResult = await pool.query(staffQuery);
    const staffUsers = staffResult.rows;

    if (staffUsers.length === 0) return;

    const title = 'Nueva Solicitud de Mantenimiento';
    const message = `${customerName} ha solicitado mantenimiento - ${request.request_number}`;

    // Crear notificacion y emitir alerta con sonido para cada usuario staff
    for (const staffUser of staffUsers) {
      try {
        const notification = await notificationModel.create({
          user_id: staffUser.id,
          title,
          message,
          notification_type: 'MANTENIMIENTO',
          reference_id: request.id,
          reference_type: 'maintenance_request'
        });

        if (notification) {
          // Emitir alerta especifica de nueva solicitud de mantenimiento (con sonido)
          socketService.emitToUser(staffUser.id, 'new_maintenance_alert', {
            notification: {
              id: notification.id,
              title: notification.title,
              message: notification.message,
              notification_type: 'MANTENIMIENTO',
              reference_id: request.id,
              request_number: request.request_number,
              customer_name: customerName,
              description: request.description || '',
              created_at: new Date().toISOString()
            },
            sound: true
          });

          // Actualizar contador de no leidas
          const unreadCount = await notificationModel.getUnreadCount(staffUser.id);
          socketService.emitUnreadCountUpdate(staffUser.id, unreadCount);
        }
      } catch (userErr) {
        console.error(`Error notificando a usuario staff ${staffUser.id}:`, userErr);
      }
    }

    console.log(`[Notification] Nueva solicitud de mantenimiento ${request.request_number} notificada a ${staffUsers.length} usuarios staff`);
  } catch (error) {
    console.error('Error en notifyNewMaintenanceRequestToStaff:', error);
  }
};

/**
 * Notificar llegada del tecnico al cliente para mantenimiento
 * Envia notificacion visual y sonora en tiempo real (igual que notifyArrival para pedidos)
 * @param {Object} schedule - Datos del schedule con customer_user_id y customer_name
 */
const notifyMaintenanceArrival = async (schedule) => {
  try {
    if (!schedule.customer_user_id) {
      console.error('Error: schedule.customer_user_id no definido');
      return null;
    }

    // Emitir evento de llegada de mantenimiento
    const arrivalData = {
      type: 'MAINTENANCE_ARRIVAL',
      schedule_id: schedule.schedule_id,
      schedule_number: schedule.schedule_number,
      customer_name: schedule.customer_name,
      timestamp: new Date().toISOString()
    };

    socketService.emitToUser(schedule.customer_user_id, 'delivery_arrived', arrivalData);

    console.log(`[Notification] Llegada de mantenimiento notificada a usuario ${schedule.customer_user_id}`);

    return true;
  } catch (error) {
    console.error('Error en notifyMaintenanceArrival:', error);
    return null;
  }
};

const MAINTENANCE_RESULT_LABELS = { OK: 'Todo OK', CON_DEFECTO: 'Con defectos', INOPERATIVO: 'Inoperativo' };

/**
 * Mantenimiento registrado por el técnico: sincroniza Gerencia y Base en tiempo real
 * (notificación individual + evento 'maintenance_service_completed' para refrescar sus vistas)
 * y avisa al cliente que su servicio quedó registrado.
 * @param {Object} summary - Resumen devuelto por maintenanceTechModel.completeTechnicalService
 */
const notifyMaintenanceCompleted = async (summary) => {
  try {
    const { rows: techRows } = await pool.query('SELECT full_name FROM users WHERE id = $1', [summary.technician_id]);
    const technicianName = techRows[0]?.full_name || 'El técnico';
    const resultLabel = MAINTENANCE_RESULT_LABELS[summary.result] || summary.result;

    const { rows: staff } = await pool.query(`
      SELECT u.id FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE r.code IN ('GERENTE', 'BASE') AND u.status = 'active'
    `);

    const isInoperative = summary.result === 'INOPERATIVO';
    const title = isInoperative ? 'Equipo inoperativo en mantenimiento' : 'Mantenimiento completado';
    const extra = [
      summary.equipment_out_of_service ? 'Equipo FUERA DE USO.' : null,
      summary.follow_up_required ? 'Requiere seguimiento.' : null
    ].filter(Boolean).join(' ');
    const message = `${technicianName} registró el servicio ${summary.service_number} (${summary.type_name}) de ${summary.customer_name}: ${resultLabel}.${extra ? ` ${extra}` : ''}`;

    for (const staffUser of staff) {
      await create({
        user_id: staffUser.id,
        title,
        message,
        notification_type: 'MANTENIMIENTO',
        reference_id: summary.service_id,
        reference_type: 'maintenance_service',
        is_urgent: false
      }, summary.technician_id);
    }
    socketService.emitToUsers(staff.map((s) => s.id), 'maintenance_service_completed', {
      service_id: summary.service_id,
      service_number: summary.service_number,
      customer_id: summary.customer_id,
      result: summary.result,
      follow_up_required: summary.follow_up_required
    });

    if (summary.customer_user_id) {
      const nextVisit = summary.next_maintenance_date
        ? ` Próxima visita: ${summary.next_maintenance_date.split('-').reverse().join('/')}.`
        : '';
      await create({
        user_id: summary.customer_user_id,
        title: 'Mantenimiento registrado',
        message: `Tu servicio de mantenimiento ${summary.service_number} fue registrado por ${technicianName}.${nextVisit}`,
        notification_type: 'MANTENIMIENTO',
        reference_id: summary.service_id,
        reference_type: 'maintenance_service'
      }, summary.technician_id);
    }
  } catch (error) {
    console.error('Error en notifyMaintenanceCompleted:', error);
  }
};

module.exports = {
  notifyMaintenanceCompleted,
  notifyOrderStatus,
  notifyGanagasMovement,
  notifyMaintenanceAvailable,
  notifyBirthday,
  notifyReferralActivity,
  notifyAlert,
  notifySystem,
  create,
  notifyArrival,
  notifyOrderAssigned,
  notifyDelivererAssigned,
  notifyNewOrderToStaff,
  notifyNewMaintenanceRequestToStaff,
  notifyMaintenanceArrival
};
