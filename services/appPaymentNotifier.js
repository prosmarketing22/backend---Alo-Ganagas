/**
 * Avisos de los pagos desde la App del cliente.
 * Usa notificationService.create (campana en vivo + push), nunca el modelo directo.
 * Nunca lanza: un fallo al notificar no debe deshacer el pago.
 */
const pool = require('../config/db');
const notificationService = require('./notificationService');
const socketService = require('./socketService');
const { methodLabel, money, paymentCode } = require('../models/appPaymentModel');

const getManagerIds = async () => {
  const result = await pool.query(`
    SELECT u.id FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE r.code = 'GERENTE' AND u.status = 'active'
  `);
  return result.rows.map(r => r.id);
};

const getCustomerInfo = async (customerId) => {
  const result = await pool.query(`
    SELECT c.user_id, u.full_name FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE c.id = $1
  `, [customerId]);
  return result.rows[0] || null;
};

const safe = (label, fn) => fn().catch(err => console.error(`[app-payments] ${label}:`, err.message));

/** Refresca en vivo la pestaña "Registro de Pagos" de Gerencia */
const broadcastToManagers = (payment) => safe('broadcast', async () => {
  const ids = await getManagerIds();
  if (ids.length === 0) return;
  socketService.emitToUsers(ids, 'app_payment_update', {
    id: payment.id,
    order_id: payment.order_id,
    status: payment.status
  });
});

/** El cliente envió (o reenvió) su pago: Gerencia debe verificar el ingreso */
const notifyManagersSubmitted = (payment, order, resubmitted = false) => safe('notifyManagersSubmitted', async () => {
  const [ids, customer] = await Promise.all([getManagerIds(), getCustomerInfo(payment.customer_id)]);
  const customerName = customer?.full_name || 'Un cliente';
  const title = resubmitted ? 'Pago corregido por verificar' : 'Pago desde la App por verificar';
  const message = `${customerName} envió ${methodLabel(payment.payment_method)} ${money(payment.amount)} ` +
    `del pedido ${order.order_number} (${paymentCode(payment.id)}). Verifica que el dinero ingresó antes de asignar ` +
    'repartidor: desde el detalle del pedido o en Configuración › Métodos de Pago › Registro de Pagos.';

  for (const userId of ids) {
    await notificationService.create({
      user_id: userId,
      title,
      message,
      notification_type: 'PEDIDO',
      reference_id: payment.id,
      reference_type: 'app_payment'
    });
  }
  socketService.emitToUsers(ids, 'app_payment_update', {
    id: payment.id,
    order_id: payment.order_id,
    status: payment.status
  });
});

/** Resultado de la revisión de Gerencia para el cliente (abre el detalle del pedido) */
const notifyCustomerReviewed = (payment, order, action) => safe('notifyCustomerReviewed', async () => {
  const customer = await getCustomerInfo(payment.customer_id);
  if (!customer?.user_id) return;

  const texts = {
    CONFIRMADO: {
      title: 'Pago confirmado',
      message: `Confirmamos tu pago de ${money(payment.amount)} con ${methodLabel(payment.payment_method)} ` +
        `para el pedido ${order.order_number}. ¡Gracias!`
    },
    OBSERVADO: {
      title: 'Tu pago necesita revisión',
      message: `Revisamos tu pago del pedido ${order.order_number}: ${payment.review_note}. Puedes corregirlo desde la App.`
    },
    ANULADO: {
      title: 'Pago anulado',
      message: `El pago desde la App del pedido ${order.order_number} fue anulado: ${payment.review_note}.`
    }
  };
  const text = texts[action];
  if (!text) return;

  await notificationService.create({
    user_id: customer.user_id,
    title: text.title,
    message: text.message,
    notification_type: 'PEDIDO',
    reference_id: order.id,
    reference_type: 'order'
  });
  socketService.emitToUser(customer.user_id, 'app_payment_update', {
    id: payment.id,
    order_id: payment.order_id,
    status: payment.status
  });
});

/** El repartidor asignado debe saber si cobra o no al entregar */
const notifyDeliverer = (payment, order, action) => safe('notifyDeliverer', async () => {
  if (!order.deliverer_id) return;
  const texts = {
    CONFIRMADO: {
      title: 'Pedido pagado desde la App',
      message: `El pedido ${order.order_number} ya fue pagado con ${methodLabel(payment.payment_method)} ` +
        `(${money(payment.amount)}) y Gerencia lo verificó. No cobres al entregar.`
    },
    REVERTIDO: {
      title: 'Pago desde la App sin confirmar',
      message: `El pago desde la App del pedido ${order.order_number} ya no está confirmado. ` +
        'Cobra al entregar o consulta con Gerencia.'
    }
  };
  const text = texts[action];
  if (!text) return;

  await notificationService.create({
    user_id: order.deliverer_id,
    title: text.title,
    message: text.message,
    notification_type: 'PEDIDO',
    reference_id: order.id,
    reference_type: 'order'
  });
});

module.exports = {
  broadcastToManagers,
  notifyManagersSubmitted,
  notifyCustomerReviewed,
  notifyDeliverer
};
