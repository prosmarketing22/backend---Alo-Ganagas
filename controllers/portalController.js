const portalModel = require('../models/portalModel');
const orderModel = require('../models/orderModel');
const customerServiceModel = require('../models/customerServiceModel');
const paymentMethodConfigModel = require('../models/paymentMethodConfigModel');
const pool = require('../config/db');
const path = require('path');
const s3Service = require('../services/s3Service');
const { streamOsinergminFile } = require('../utils/osinergminFiles');

/**
 * Obtener resumen de cuenta del cliente autenticado
 */
const getSummary = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const summary = await portalModel.getSummary(userId);

    if (!summary) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getSummary:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mis pedidos
 */
const getMyOrders = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;

    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      order_status: req.query.order_status || req.query.status,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      scheduled: ['upcoming', 'all'].includes(req.query.scheduled) ? req.query.scheduled : undefined
    };

    const result = await portalModel.getMyOrders(customerId, filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getMyOrders:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener detalle de un pedido
 */
const getOrderDetail = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const order = await portalModel.getOrderDetail(id, customerId);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Pedido no encontrado' });
    }

    res.json({ success: true, data: order });
  } catch (error) {
    console.error('Error en getOrderDetail:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Crear pedido desde el portal (endpoint simplificado para clientes)
 * Soporta multipart/form-data para subir voucher de pago
 */
const createOrder = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;

    // Parsear datos del body (pueden venir como JSON string si es multipart)
    let bodyData = req.body;
    if (typeof bodyData.products === 'string') {
      bodyData.products = JSON.parse(bodyData.products);
    }
    if (typeof bodyData.use_ganagas === 'string') {
      bodyData.use_ganagas = bodyData.use_ganagas === 'true';
    }
    if (typeof bodyData.ganagas_amount === 'string') {
      bodyData.ganagas_amount = parseFloat(bodyData.ganagas_amount) || 0;
    }

    const {
      products,
      delivery_address,
      delivery_reference,
      latitude,
      longitude,
      payment_method = 'EFECTIVO',
      use_ganagas = false,
      ganagas_amount = 0,
      notes,
      scheduled_at
    } = bodyData;

    if (!products || products.length === 0) {
      return res.status(400).json({ success: false, message: 'Debe incluir al menos un producto' });
    }

    if (!delivery_address) {
      return res.status(400).json({ success: false, message: 'Debe especificar dirección de entrega' });
    }

    // El método elegido debe ser uno de los configurados (EFECTIVO siempre está disponible)
    const activeMethods = await paymentMethodConfigModel.getActivePaymentMethods();
    if (!activeMethods.some(m => m.method_type === payment_method)) {
      return res.status(400).json({ success: false, message: 'El método de pago seleccionado no está disponible' });
    }

    // Pedido programado: "YYYY-MM-DDTHH:MM" en hora de Lima, dentro del
    // horario de atención configurado por el GERENTE.
    let scheduledAt = null;
    if (scheduled_at) {
      const settings = await customerServiceModel.getSettings();
      const validation = customerServiceModel.validateScheduledAt(settings, scheduled_at);
      if (!validation.ok) {
        return res.status(400).json({ success: false, message: validation.message });
      }
      scheduledAt = validation.date;
    }

    // Validar voucher para métodos que no son efectivo
    let voucherPath = null;
    if (payment_method !== 'EFECTIVO' && req.file) {
      const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
      const ext = path.extname(req.file.originalname).toLowerCase();
      const filename = `voucher-${uniqueSuffix}${ext}`;
      const key = `vouchers/${filename}`;
      await s3Service.uploadFile(key, req.file.buffer, req.file.mimetype);
      voucherPath = `/uploads/${key}`;
    }

    // Transformar products a details para orderModel
    const details = products.map(p => ({
      product_id: p.product_id,
      quantity: p.quantity,
      is_exchange: p.is_exchange || false,
      // Venta con envase nuevo (COMPLETO): el backend cobra el precio del envase
      includes_container: p.includes_container === true || p.includes_container === 'true',
      notes: p.notes || null
    }));

    // Preparar datos para orderModel.create
    const orderData = {
      customer_id: customerId,
      delivery_address,
      delivery_reference: delivery_reference || null,
      latitude: latitude || null,
      longitude: longitude || null,
      payment_method,
      discount: 0,
      use_ganagas_balance: use_ganagas,
      ganagas_amount: parseFloat(ganagas_amount) || 0,
      notes: notes || null,
      details,
      voucher_path: voucherPath,
      scheduled_at: scheduledAt
    };

    // Crear pedido usando orderModel.createFromPortal (sin validar stock)
    // El stock se valida y descuenta cuando el gerente asigna almacén
    const order = await orderModel.createFromPortal(orderData, userId);

    res.status(201).json({
      success: true,
      data: order,
      message: scheduledAt ? 'Pedido programado exitosamente' : 'Pedido creado exitosamente'
    });
  } catch (error) {
    console.error('Error en createOrder:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mis envases prestados
 */
const getMyLoans = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const loans = await portalModel.getMyLoans(customerId);

    res.json({ success: true, data: loans });
  } catch (error) {
    console.error('Error en getMyLoans:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mi saldo GANAGAS e historial
 */
const getMyGanagas = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;

    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      bonus_type: req.query.bonus_type,
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const result = await portalModel.getMyGanagas(customerId, filters);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error('Error en getMyGanagas:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mis referidos
 */
const getMyReferrals = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const referrals = await portalModel.getMyReferrals(customerId);

    res.json({ success: true, data: referrals });
  } catch (error) {
    console.error('Error en getMyReferrals:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mi codigo de referido
 */
const getReferralCode = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const referralData = await portalModel.getReferralCode(customerId);

    res.json({ success: true, data: referralData });
  } catch (error) {
    console.error('Error en getReferralCode:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Actualizar perfil (datos de usuario y cliente)
 */
const updateProfile = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const { full_name, phone, email, birth_date, address, district, reference } = req.body;

    const result = await portalModel.updateProfile(userId, {
      full_name,
      phone,
      email,
      birth_date,
      address,
      district,
      reference
    });

    if (!result || (!result.user && !result.customer)) {
      return res.status(400).json({ success: false, message: 'No se pudo actualizar el perfil' });
    }

    res.json({ success: true, data: result, message: 'Perfil actualizado exitosamente' });
  } catch (error) {
    console.error('Error en updateProfile:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Solicitar mantenimiento
 */
const requestMaintenance = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const { description } = req.body;
    const request = await portalModel.requestMaintenance(customerId, description);

    // Notificar a usuarios staff (GERENTE, BASE, REPARTIDOR) con sonido
    try {
      const notificationService = require('../services/notificationService');
      await notificationService.notifyNewMaintenanceRequestToStaff(request, customerId);
    } catch (notifErr) {
      console.error('Error enviando notificacion de mantenimiento a staff:', notifErr);
    }

    res.json({
      success: true,
      data: request,
      message: 'Solicitud de mantenimiento registrada. Pronto nos contactaremos contigo.'
    });
  } catch (error) {
    console.error('Error en requestMaintenance:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener productos disponibles para el cliente
 */
const getAvailableProducts = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    // Obtener customer_id desde user_id
    const customerQuery = `
      SELECT id FROM customers WHERE user_id = $1 AND status = 'active'
    `;
    const customerResult = await pool.query(customerQuery, [userId]);

    if (customerResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
    }

    const customerId = customerResult.rows[0].id;
    const products = await portalModel.getAvailableProducts(customerId);

    res.json({ success: true, data: products });
  } catch (error) {
    console.error('Error en getAvailableProducts:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener documentos OSINERGMIN publicados
 */
const getOsinergminDocuments = async (req, res) => {
  try {
    const documents = await portalModel.getOsinergminDocuments();

    res.json({ success: true, data: documents });
  } catch (error) {
    console.error('Error en getOsinergminDocuments:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Previsualizar documento OSINERGMIN (inline)
 */
const previewDocument = async (req, res) => {
  try {
    const { id } = req.params;

    // Portal del cliente: solo documentos activos y publicados
    const query = `
      SELECT file_path, original_filename AS file_name, mime_type AS file_type
      FROM osinergmin_documents
      WHERE id = $1 AND status = 'active' AND is_published = true
    `;
    const result = await pool.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado o no disponible'
      });
    }

    await streamOsinergminFile(res, result.rows[0], 'inline');
  } catch (error) {
    console.error('Error en previewDocument:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Descargar documento OSINERGMIN
 */
const downloadDocument = async (req, res) => {
  try {
    const { id } = req.params;

    // Portal del cliente: solo documentos activos y publicados
    const query = `
      SELECT file_path, original_filename AS file_name, mime_type AS file_type
      FROM osinergmin_documents
      WHERE id = $1 AND status = 'active' AND is_published = true
    `;
    const result = await pool.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Documento no encontrado o no disponible'
      });
    }

    await streamOsinergminFile(res, result.rows[0], 'attachment');
  } catch (error) {
    console.error('Error en downloadDocument:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener formas de ganar puntos GANAGAS
 * Endpoint publico para clientes - muestra configuracion de bonos
 */
const getWaysToEarn = async (req, res) => {
  try {
    const waysToEarn = await portalModel.getWaysToEarn();
    res.json({ success: true, data: waysToEarn });
  } catch (error) {
    console.error('Error en getWaysToEarn:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getSummary,
  getMyOrders,
  getOrderDetail,
  createOrder,
  getMyLoans,
  getMyGanagas,
  getMyReferrals,
  getReferralCode,
  updateProfile,
  requestMaintenance,
  getAvailableProducts,
  getOsinergminDocuments,
  previewDocument,
  downloadDocument,
  getWaysToEarn
};
