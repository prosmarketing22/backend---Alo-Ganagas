const orderModel = require('../models/orderModel');
const customerServiceModel = require('../models/customerServiceModel');
const salesHistoryModel = require('../models/salesHistoryModel');
const path = require('path');
const s3Service = require('../services/s3Service');

/**
 * Obtener todos los pedidos con filtros
 */
const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      order_status: req.query.order_status,
      payment_status: req.query.payment_status,
      customer_id: req.query.customer_id,
      deliverer_id: req.query.deliverer_id,
      payment_method: req.query.payment_method,
      is_credit: req.query.is_credit === 'true' ? true :
                 req.query.is_credit === 'false' ? false : undefined,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      search: req.query.search,
      // Agenda de despacho: 'today' | 'scheduled'; tipo: 'scheduled' | 'immediate'
      dispatch: ['today', 'scheduled'].includes(req.query.dispatch) ? req.query.dispatch : undefined,
      schedule_type: ['scheduled', 'immediate'].includes(req.query.schedule_type) ? req.query.schedule_type : undefined
    };

    const result = await orderModel.getAll(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getAll orders:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedido por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await orderModel.getById(id);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Pedido no encontrado' });
    }

    res.json({ success: true, data: order });
  } catch (error) {
    console.error('Error en getById order:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Crear pedido
 */
const create = async (req, res) => {
  try {
    const userId = req.user?.id;

    // "Programar Pedido" (Gerencia/Base): "YYYY-MM-DDTHH:MM" en hora de Lima,
    // dentro del horario de atención. Sin fecha = Pedido Inmediato.
    let scheduledAt = null;
    if (req.body?.scheduled_at) {
      const settings = await customerServiceModel.getSettings();
      const validation = customerServiceModel.validateScheduledAt(
        { ...settings, max_days_ahead: customerServiceModel.MAX_DAYS_AHEAD_LIMIT },
        req.body.scheduled_at
      );
      if (!validation.ok) {
        return res.status(400).json({ success: false, message: validation.message });
      }
      scheduledAt = validation.date;
    }

    const order = await orderModel.create({ ...req.body, scheduled_at: scheduledAt }, userId);
    res.status(201).json({
      success: true,
      data: order,
      message: scheduledAt ? 'Pedido programado exitosamente' : 'Pedido creado exitosamente'
    });
  } catch (error) {
    console.error('Error en create order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Confirmar pedido
 */
const confirm = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const order = await orderModel.confirm(id, userId);
    res.json({ success: true, data: order, message: 'Pedido confirmado' });
  } catch (error) {
    console.error('Error en confirm order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Asignar repartidor
 */
const assign = async (req, res) => {
  try {
    const { id } = req.params;
    const { deliverer_id } = req.body;
    const userId = req.user?.id;

    if (!deliverer_id) {
      return res.status(400).json({ success: false, message: 'Debe especificar el repartidor' });
    }

    const order = await orderModel.assign(id, deliverer_id, userId);
    res.json({ success: true, data: order, message: 'Repartidor asignado' });
  } catch (error) {
    console.error('Error en assign order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Marcar en camino
 * Acepta warehouse_assignments opcional para asignar almacenes a productos sin almacen
 */
const markInTransit = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const { warehouse_assignments } = req.body || {};
    const order = await orderModel.markInTransit(id, userId, warehouse_assignments);
    res.json({ success: true, data: order, message: 'Pedido en camino' });
  } catch (error) {
    console.error('Error en markInTransit order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Marcar llegada al destino y notificar al cliente
 * Envia notificacion sonora y visual al cliente
 */
const markArrived = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const result = await orderModel.markArrived(id, userId);
    res.json({
      success: true,
      data: result,
      message: 'Llegada registrada y cliente notificado'
    });
  } catch (error) {
    console.error('Error en markArrived order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Entregar pedido
 * Soporta multipart/form-data para subir vouchers de pago (multiples archivos)
 */
const deliver = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    console.log('=== DELIVER ORDER ===');
    console.log('Order ID:', id);
    console.log('User ID:', userId);
    console.log('Body recibido:', JSON.stringify(req.body, null, 2));
    console.log('Files:', req.files ? JSON.stringify(Object.keys(req.files)) : 'none');

    // Parsear datos del body (pueden venir como JSON string si es multipart)
    let bodyData = req.body;
    if (typeof bodyData.amount_paid === 'string') {
      bodyData.amount_paid = parseFloat(bodyData.amount_paid) || 0;
    }
    if (typeof bodyData.change_amount === 'string') {
      bodyData.change_amount = parseFloat(bodyData.change_amount) || 0;
    }
    if (typeof bodyData.details_received === 'string') {
      bodyData.details_received = JSON.parse(bodyData.details_received);
    }
    if (typeof bodyData.mixed_payment_details === 'string') {
      bodyData.mixed_payment_details = JSON.parse(bodyData.mixed_payment_details);
    }
    if (typeof bodyData.additional_returns === 'string') {
      bodyData.additional_returns = JSON.parse(bodyData.additional_returns);
    }
    // Parsear datos de puntos GANAGAS
    if (bodyData.use_ganagas_balance === 'true' || bodyData.use_ganagas_balance === true) {
      bodyData.use_ganagas_balance = true;
      bodyData.ganagas_amount = parseFloat(bodyData.ganagas_amount) || 0;
    } else {
      bodyData.use_ganagas_balance = false;
      bodyData.ganagas_amount = 0;
    }

    // Parsear fise_dni si existe
    if (bodyData.fise_dni) {
      bodyData.fise_dni = bodyData.fise_dni.toString().trim();
    }

    // Parsear debt_payment si viene como string
    if (typeof bodyData.debt_payment === 'string') {
      bodyData.debt_payment = JSON.parse(bodyData.debt_payment);
    }

    // Subir vouchers de entrega a S3 y construir paths
    const deliveryVouchers = req.files?.delivery_vouchers || [];
    if (deliveryVouchers.length > 0) {
      let voucherMapping = {};
      if (bodyData.voucher_mapping) {
        voucherMapping = typeof bodyData.voucher_mapping === 'string'
          ? JSON.parse(bodyData.voucher_mapping)
          : bodyData.voucher_mapping;
      }

      const voucherPaths = {};
      for (let index = 0; index < deliveryVouchers.length; index++) {
        const file = deliveryVouchers[index];
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname).toLowerCase();
        const filename = `delivery-voucher-${uniqueSuffix}${ext}`;
        const key = `voucher_repartidor/${filename}`;
        await s3Service.uploadFile(key, file.buffer, file.mimetype);
        const filePath = `/uploads/${key}`;

        for (const [method, fileIndex] of Object.entries(voucherMapping)) {
          if (parseInt(fileIndex) === index) {
            voucherPaths[method] = filePath;
            break;
          }
        }
        if (index === 0) {
          bodyData.delivery_voucher_path = filePath;
        }
      }

      if (bodyData.mixed_payment_details && Array.isArray(bodyData.mixed_payment_details)) {
        bodyData.mixed_payment_details = bodyData.mixed_payment_details.map(payment => ({
          ...payment,
          voucher_path: voucherPaths[payment.method] || null
        }));
      }
    }

    // Subir vouchers de cobro de deuda a S3
    const debtVouchers = req.files?.debt_vouchers || [];
    if (debtVouchers.length > 0 && bodyData.debt_payment) {
      let debtVoucherMapping = {};
      if (bodyData.debt_voucher_mapping) {
        debtVoucherMapping = typeof bodyData.debt_voucher_mapping === 'string'
          ? JSON.parse(bodyData.debt_voucher_mapping)
          : bodyData.debt_voucher_mapping;
      }

      const debtVoucherPaths = {};
      let firstDebtVoucherPath = null;
      for (let index = 0; index < debtVouchers.length; index++) {
        const file = debtVouchers[index];
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname).toLowerCase();
        const filename = `debt-voucher-${uniqueSuffix}${ext}`;
        const key = `voucher_repartidor/${filename}`;
        await s3Service.uploadFile(key, file.buffer, file.mimetype);
        const filePath = `/uploads/${key}`;

        if (index === 0) firstDebtVoucherPath = filePath;

        for (const [method, fileIndex] of Object.entries(debtVoucherMapping)) {
          if (parseInt(fileIndex) === index) {
            debtVoucherPaths[method] = filePath;
            break;
          }
        }
      }

      if (bodyData.debt_payment.mixed_payment_details && Array.isArray(bodyData.debt_payment.mixed_payment_details)) {
        bodyData.debt_payment.mixed_payment_details = bodyData.debt_payment.mixed_payment_details.map(payment => ({
          ...payment,
          voucher_path: debtVoucherPaths[payment.method] || null
        }));
      }

      const debtMethod = bodyData.debt_payment.payment_method;
      if (debtVoucherPaths[debtMethod]) {
        bodyData.debt_payment.voucher_path = debtVoucherPaths[debtMethod];
      } else if (firstDebtVoucherPath) {
        bodyData.debt_payment.voucher_path = firstDebtVoucherPath;
      }
    }

    console.log('Body procesado para modelo:', JSON.stringify({
      amount_paid: bodyData.amount_paid,
      change_amount: bodyData.change_amount,
      actual_payment_method: bodyData.actual_payment_method,
      use_ganagas_balance: bodyData.use_ganagas_balance,
      ganagas_amount: bodyData.ganagas_amount,
      details_received: bodyData.details_received ? 'SI' : 'NO',
      mixed_payment_details: bodyData.mixed_payment_details ? 'SI' : 'NO',
      debt_payment: bodyData.debt_payment ? 'SI' : 'NO'
    }, null, 2));

    const result = await orderModel.deliver(id, bodyData, userId);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en deliver order:', error.message);
    console.error('Stack:', error.stack);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Cancelar pedido
 */
const cancel = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const userId = req.user?.id;
    const order = await orderModel.cancel(id, reason, userId);
    res.json({ success: true, data: order, message: 'Pedido cancelado' });
  } catch (error) {
    console.error('Error en cancel order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar pedido (soft delete)
 * Cambia el estado del pedido a DELETED
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const result = await orderModel.softDelete(id, userId);
    res.json(result);
  } catch (error) {
    console.error('Error en remove order:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos de un repartidor
 */
const getByDeliverer = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.query;
    const orders = await orderModel.getByDeliverer(id, status);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getByDeliverer:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos pendientes
 */
const getPending = async (req, res) => {
  try {
    const orders = await orderModel.getPending();
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getPending:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener historial de pedidos de cliente
 */
const getByCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const { limit } = req.query;
    const orders = await orderModel.getByCustomer(id, limit);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getByCustomer:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener conteo de pedidos por estado
 * Para los cards de resumen en la página de pedidos
 */
const getStatusCounts = async (req, res) => {
  try {
    const counts = await orderModel.getCountByStatus();
    res.json({ success: true, data: counts });
  } catch (error) {
    console.error('Error en getStatusCounts:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Calendario de pedidos programados: GET /orders/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
 * (fechas en hora de Lima, inclusive; máximo 62 días por consulta)
 */
const CALENDAR_MAX_DAYS = 62;
const isDateStr = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

const getCalendar = async (req, res) => {
  try {
    const { from, to } = req.query;
    if (!isDateStr(from) || !isDateStr(to)) {
      return res.status(400).json({ success: false, message: 'Parámetros from y to requeridos (YYYY-MM-DD)' });
    }
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
    if (days < 0 || days > CALENDAR_MAX_DAYS) {
      return res.status(400).json({ success: false, message: `El rango debe ser de 0 a ${CALENDAR_MAX_DAYS} días` });
    }
    const orders = await orderModel.getCalendar(from, to);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getCalendar:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Conteos de la agenda de despacho (para hoy / programados próximos días)
 */
const getDispatchCounts = async (req, res) => {
  try {
    const counts = await orderModel.getDispatchCounts();
    res.json({ success: true, data: counts });
  } catch (error) {
    console.error('Error en getDispatchCounts:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener resumen de pedidos
 */
const getSummary = async (req, res) => {
  try {
    // Aceptar ambos formatos de parámetros por compatibilidad
    const date_from = req.query.date_from || req.query.start_date;
    const date_to = req.query.date_to || req.query.end_date;

    const summary = await salesHistoryModel.getSummary({ date_from, date_to });

    // Mapear al formato esperado por el frontend
    const deliveredOrders = parseInt(summary.delivered_orders) || 0;
    const totalSales = parseFloat(summary.total_sales) || 0;

    const mappedSummary = {
      total_sales: totalSales,
      completed_orders: deliveredOrders,
      cancelled_orders: parseInt(summary.cancelled_orders) || 0,
      average_sale: deliveredOrders > 0 ? totalSales / deliveredOrders : 0,
      // Datos adicionales útiles
      total_orders: parseInt(summary.total_orders) || 0,
      total_discount: parseFloat(summary.total_discount) || 0,
      total_ganagas_used: parseFloat(summary.total_ganagas_used) || 0,
      cash_sales: parseFloat(summary.cash_sales) || 0,
      yape_sales: parseFloat(summary.yape_sales) || 0,
      plin_sales: parseFloat(summary.plin_sales) || 0,
      transfer_sales: parseFloat(summary.transfer_sales) || 0,
      credit_sales: parseFloat(summary.credit_sales) || 0,
      credit_orders: parseInt(summary.credit_orders) || 0
    };

    res.json({ success: true, data: mappedSummary });
  } catch (error) {
    console.error('Error en getSummary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener repartidores disponibles
 */
const getDeliverers = async (req, res) => {
  try {
    const deliverers = await orderModel.getDeliverers();
    res.json({ success: true, data: deliverers });
  } catch (error) {
    console.error('Error en getDeliverers:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mis pedidos (para repartidor autenticado)
 */
const getMyOrders = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { status } = req.query;
    const orders = await orderModel.getByDeliverer(userId, status);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getMyOrders:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener historial de intercambios de balones del repartidor autenticado
 */
const getMyCylinderExchanges = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { date_from, date_to } = req.query;
    const exchanges = await orderModel.getCylinderExchangesByDeliverer(userId, date_from, date_to);
    res.json({ success: true, data: exchanges });
  } catch (error) {
    console.error('Error en getMyCylinderExchanges:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener resumen de intercambios de balones del repartidor autenticado
 */
const getMyCylinderExchangeSummary = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { date } = req.query;
    const summary = await orderModel.getCylinderExchangeSummary(userId, date);
    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getMyCylinderExchangeSummary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener conteo de pedidos pendientes
 */
const getPendingCount = async (req, res) => {
  try {
    const count = await orderModel.getPendingCount();
    res.json({ success: true, data: { count } });
  } catch (error) {
    console.error('Error en getPendingCount:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Pre-registrar pago e intercambios por gerente/base
 * Permite registrar el pago e intercambios ANTES de la entrega física
 * El repartidor luego solo confirma la entrega
 */
const preregisterPaymentAndExchange = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    // Validar datos de entrada
    const { payment_details, exchange_details, notes } = req.body;

    if (!payment_details && !exchange_details) {
      return res.status(400).json({
        success: false,
        message: 'Debe proporcionar al menos detalles de pago o de intercambio'
      });
    }

    const result = await orderModel.preregisterPaymentAndExchange(
      id,
      { payment_details, exchange_details, notes },
      userId
    );

    res.json(result);
  } catch (error) {
    console.error('Error en preregisterPaymentAndExchange:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos del repartidor autenticado con información de pre-registro
 * Los pedidos pre-registrados se muestran primero
 */
const getMyOrdersWithPreregistration = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { status } = req.query;
    const orders = await orderModel.getByDelivererWithPreregistration(userId, status);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getMyOrdersWithPreregistration:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos disponibles para pre-registro
 * Para que gerentes/base vean qué pedidos pueden pre-registrar
 */
const getOrdersForPreregistration = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      deliverer_id: req.query.deliverer_id,
      search: req.query.search
    };

    const result = await orderModel.getOrdersForPreregistration(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getOrdersForPreregistration:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Limpiar pre-registro de un pedido
 * Permite cancelar un pre-registro si fue un error
 */
const clearPreregistration = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const result = await orderModel.clearPreregistration(id, userId);
    res.json(result);
  } catch (error) {
    console.error('Error en clearPreregistration:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos disponibles para autoasignacion
 * Los repartidores pueden ver pedidos CONFIRMADOS sin asignar
 */
const getAvailableForSelfAssign = async (req, res) => {
  try {
    const orders = await orderModel.getAvailableForSelfAssign();
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getAvailableForSelfAssign:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Autoasignacion de pedido por repartidor
 * El repartidor autenticado se asigna a si mismo el pedido
 */
const selfAssign = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const order = await orderModel.selfAssign(id, userId);
    res.json({
      success: true,
      data: order,
      message: 'Pedido asignado exitosamente'
    });
  } catch (error) {
    console.error('Error en selfAssign:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Exportar datos de pedidos para Excel
 */
const exportToExcel = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      order_status: req.query.order_status,
      customer_id: req.query.customer_id,
      deliverer_id: req.query.deliverer_id,
      payment_method: req.query.payment_method
    };

    const data = await salesHistoryModel.getExportData(filters);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error en exportToExcel:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getAll,
  getById,
  create,
  confirm,
  assign,
  markInTransit,
  markArrived,
  deliver,
  cancel,
  remove,
  getByDeliverer,
  getPending,
  getByCustomer,
  getSummary,
  getStatusCounts,
  getDispatchCounts,
  getCalendar,
  getDeliverers,
  getMyOrders,
  getMyCylinderExchanges,
  getMyCylinderExchangeSummary,
  getPendingCount,
  preregisterPaymentAndExchange,
  getMyOrdersWithPreregistration,
  getOrdersForPreregistration,
  clearPreregistration,
  getAvailableForSelfAssign,
  selfAssign,
  exportToExcel
};
