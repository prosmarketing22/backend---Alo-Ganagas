const express = require('express');
const cors = require('cors');
const http = require('http');
require('dotenv').config();

const pool = require('./config/db');
const socketService = require('./services/socketService');
const birthdayScheduler = require('./services/birthdayScheduler');
const firebaseAdmin = require('./services/firebaseAdmin');
const notificationRetryWorker = require('./services/notificationRetryWorker');

// Inicializar Firebase Admin SDK (silencioso si faltan credenciales)
firebaseAdmin.initialize();

// Importar rutas
const authRoutes = require('./routes/authRoutes');
const usersRoutes = require('./routes/usersRoutes');
const rolesRoutes = require('./routes/rolesRoutes');
const permissionsRoutes = require('./routes/permissionsRoutes');
const rolesPermissionsRoutes = require('./routes/rolesPermissionsRoutes');
const brandRoutes = require('./routes/brandRoutes');
const warehouseRoutes = require('./routes/warehouseRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const configurationRoutes = require('./routes/configurationRoutes');
const productRoutes = require('./routes/productRoutes');
const collaboratorRoutes = require('./routes/collaboratorRoutes');
const attendanceRoutes = require('./routes/attendanceRoutes');
const customerRoutes = require('./routes/customerRoutes');
const specialPriceRoutes = require('./routes/specialPriceRoutes');
const bonusScaleRoutes = require('./routes/bonusScaleRoutes');
const inventoryRoutes = require('./routes/inventoryRoutes');
const customerLoanRoutes = require('./routes/customerLoanRoutes');
const supplierLoanRoutes = require('./routes/supplierLoanRoutes');
const orderRoutes = require('./routes/orderRoutes');
const ganagasRoutes = require('./routes/ganagasRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const portalRoutes = require('./routes/portalRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const dashboardGerenteRoutes = require('./routes/dashboardGerenteRoutes');
const salesHistoryRoutes = require('./routes/salesHistoryRoutes');
const maintenanceRoutes = require('./routes/maintenanceRoutes');
const repartidorRoutes = require('./routes/repartidorRoutes');
const osinergminRoutes = require('./routes/osinergminRoutes');
const paymentMethodConfigRoutes = require('./routes/paymentMethodConfigRoutes');
const orderPaymentRoutes = require('./routes/orderPaymentRoutes');
const cashRegisterRoutes = require('./routes/cashRegisterRoutes');
const expenseCategoryRoutes = require('./routes/expenseCategoryRoutes');
const measurementUnitRoutes = require('./routes/measurementUnitRoutes');
const productWarehouseStockRoutes = require('./routes/productWarehouseStockRoutes');
const customerCreditRoutes = require('./routes/customerCreditRoutes');
const profitReportRoutes = require('./routes/profitReportRoutes');
const legalRoutes = require('./routes/legalRoutes');
const legalModel = require('./models/legalModel');
const customerServiceRoutes = require('./routes/customerServiceRoutes');
const customerServiceModel = require('./models/customerServiceModel');
const customerProfileSchema = require('./models/customerProfileSchema');
const reportRoutes = require('./routes/reportRoutes');
const purchaseRoutes = require('./routes/purchaseRoutes');
const purchaseSchema = require('./models/purchaseSchema');
const creditRiskRoutes = require('./routes/creditRiskRoutes');
const creditRiskModel = require('./models/creditRiskModel');
const profitReportSchema = require('./models/profitReportSchema');
const specialPriceAdjustmentRoutes = require('./routes/specialPriceAdjustmentRoutes');
const specialPriceAdjustmentModel = require('./models/specialPriceAdjustmentModel');
const specialPriceCampaignModel = require('./models/specialPriceCampaignModel');
const creditRiskScheduler = require('./services/creditRiskScheduler');
const maintenanceTechSchema = require('./models/maintenanceTechSchema');
const collectionOperationSchema = require('./models/collectionOperationSchema');
const collectionRoutes = require('./routes/collectionRoutes');
const emailSettingsRoutes = require('./routes/emailSettingsRoutes');
const emailSettingsModel = require('./models/emailSettingsModel');
const passwordResetModel = require('./models/passwordResetModel');
const appPaymentRoutes = require('./routes/appPaymentRoutes');
const appPaymentSchema = require('./models/appPaymentSchema');
const tutorialRoutes = require('./routes/tutorialRoutes');
const tutorialSchema = require('./models/tutorialSchema');
const customerKitchenBalloonModel = require('./models/customerKitchenBalloonModel');
const productTypeSchema = require('./models/productTypeSchema');
const homeServiceRoutes = require('./routes/homeServiceRoutes');
const homeServiceSchema = require('./models/homeServiceSchema');
const appAccessRoutes = require('./routes/appAccessRoutes');
const appAccessSchema = require('./models/appAccessSchema');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 4024;

// ========================================
// DETECCION DE ENTORNO
// ========================================
const isProduction = process.env.NODE_ENV === 'production';

// Middleware - CORS configurado dinamicamente segun entorno
const getAllowedOrigins = () => {
  if (process.env.ALLOWED_ORIGINS) {
    return process.env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim());
  }
  // Fallback para desarrollo LOCAL
  return [
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:3024'
  ];
};

const corsOptions = {
  origin: getAllowedOrigins(),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Disposition', 'Content-Type', 'Content-Length']
};
app.use(cors(corsOptions));

// Inicializar Socket.IO
socketService.initialize(server, corsOptions);
app.use(express.json());

// Servir archivos desde Wasabi S3 (reemplaza express.static)
const s3Service = require('./services/s3Service');
app.get('/uploads/{*key}', async (req, res) => {
  try {
    // Express 5: {*key} retorna array de segmentos → unir con /
    const key = Array.isArray(req.params.key)
      ? req.params.key.join('/')
      : req.params.key;
    if (!key) return res.status(400).json({ error: 'Ruta de archivo no especificada' });

    // Range (p. ej. "bytes=0-"): el reproductor de video pide el archivo por partes
    // para empezar rápido y poder adelantar. Sin Range se envía completo, como antes.
    const range = typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/.test(req.headers.range)
      ? req.headers.range
      : undefined;
    const s3Response = await s3Service.getFile(key, range);
    if (s3Response.ContentType) {
      res.setHeader('Content-Type', s3Response.ContentType);
    }
    res.setHeader('Accept-Ranges', 'bytes');
    if (s3Response.ContentLength !== undefined) {
      res.setHeader('Content-Length', s3Response.ContentLength);
    }
    if (range && s3Response.ContentRange) {
      res.status(206);
      res.setHeader('Content-Range', s3Response.ContentRange);
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    // Si el navegador corta la descarga (al adelantar un video), se libera la conexión con S3
    res.on('close', () => s3Response.Body.destroy?.());
    s3Response.Body.on('error', () => res.destroy());
    s3Response.Body.pipe(res);
  } catch (error) {
    if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }
    if (error.name === 'InvalidRange' || error.$metadata?.httpStatusCode === 416) {
      return res.status(416).json({ error: 'Rango no válido' });
    }
    console.error('Error sirviendo archivo desde S3:', error.message);
    res.status(500).json({ error: 'Error al obtener el archivo' });
  }
});

// ========================================
// RUTAS DE LA API
// ========================================

// Auth (login, verify)
app.use('/api/auth', authRoutes);

// Users (CRUD usuarios)
app.use('/api/users', usersRoutes);

// Roles (CRUD roles)
app.use('/api/roles', rolesRoutes);

// Permissions (CRUD permisos)
app.use('/api/permissions', permissionsRoutes);

// Roles-Permissions (asignación de permisos a roles)
app.use('/api/roles-permissions', rolesPermissionsRoutes);

// Brands (CRUD marcas)
app.use('/api/brands', brandRoutes);

// Warehouses (CRUD almacenes)
app.use('/api/warehouses', warehouseRoutes);

// Suppliers (CRUD proveedores)
app.use('/api/suppliers', supplierRoutes);

// Configurations (CRUD configuraciones)
app.use('/api/configurations', configurationRoutes);

// Measurement Units (CRUD unidades de medida)
app.use('/api/measurement-units', measurementUnitRoutes);

// Products (CRUD productos)
app.use('/api/products', productRoutes);

// Collaborators (CRUD colaboradores)
app.use('/api/collaborators', collaboratorRoutes);

// Attendances (Control de asistencias)
app.use('/api/attendances', attendanceRoutes);

// Customers (CRUD clientes con sistema de referidos)
app.use('/api/customers', customerRoutes);

// Special Prices (Precios especiales por cliente)
app.use('/api/special-prices', specialPriceRoutes);

// Bonus Scales (Escalas de bonos de arranque)
app.use('/api/bonus-scales', bonusScaleRoutes);

// Inventory (Movimientos de inventario)
app.use('/api/inventory', inventoryRoutes);

// Customer Loans (Préstamos de envases a clientes)
app.use('/api/customer-loans', customerLoanRoutes);

// Supplier Loans (Préstamos de envases con proveedores)
app.use('/api/supplier-loans', supplierLoanRoutes);

// Orders (Pedidos)
app.use('/api/orders', orderRoutes);

// GANAGAS (Sistema de compensacion y bonos)
app.use('/api/ganagas', ganagasRoutes);

// Notifications (Sistema de notificaciones)
app.use('/api/notifications', notificationRoutes);

// Portal (Portal de clientes)
app.use('/api/portal', portalRoutes);

// Dashboard (Dashboard BASE)
app.use('/api/dashboard', dashboardRoutes);

// Dashboard Gerente (Dashboard Ejecutivo)
app.use('/api/dashboard-gerente', dashboardGerenteRoutes);

// Sales History (Historial de ventas)
app.use('/api/sales', salesHistoryRoutes);

// Maintenance (Sistema de mantenimiento)
app.use('/api/maintenance', maintenanceRoutes);

// Repartidor (Modulo del repartidor)
app.use('/api/repartidor', repartidorRoutes);

// OSINERGMIN (Documentos OSINERGMIN)
app.use('/api/osinergmin', osinergminRoutes);

// Payment Method Config (Configuración de métodos de pago)
app.use('/api/payment-methods', paymentMethodConfigRoutes);

// Order Payments (Pagos de pedidos)
app.use('/api/order-payments', orderPaymentRoutes);

// Cash Registers (Cajas de motorizados)
app.use('/api/cash-registers', cashRegisterRoutes);

// Expense Categories (Categorías de gastos)
app.use('/api/expense-categories', expenseCategoryRoutes);

// Product Warehouse Stock (Stock de productos por almacén)
app.use('/api/product-warehouse-stock', productWarehouseStockRoutes);

// Customer Credits (Sistema de créditos de clientes)
app.use('/api/customer-credits', customerCreditRoutes);

// Profit Reports (Reportes de utilidad - Solo GERENTE)
app.use('/api/profit-reports', profitReportRoutes);

// Legal (Politica de Privacidad y Terminos - lectura publica, edicion GERENTE)
app.use('/api/legal', legalRoutes);

// Horario de atencion y canales de contacto (lectura publica, edicion GERENTE)
app.use('/api/customer-service', customerServiceRoutes);

// Reportes de clientes, cobranza, billetera, ventas (Solo GERENTE)
app.use('/api/reports', reportRoutes);

// Compras a proveedores y cuentas por pagar (solo GERENTE)
app.use('/api/purchases', purchaseRoutes);

// Reglas de riesgo de cobranza (solo GERENTE)
app.use('/api/credit-risk', creditRiskRoutes);

// Ajuste masivo de precios especiales con historial y reversión (solo GERENTE)
app.use('/api/special-price-adjustments', specialPriceAdjustmentRoutes);

// Cobro y devolución unificados (repartidor) + reporte para Gerencia y Base
app.use('/api/collections', collectionRoutes);

// Correo de envío (SMTP) para la recuperación de contraseña (solo GERENTE)
app.use('/api/email-settings', emailSettingsRoutes);

// Pagos de pedidos desde la App del cliente (Yape / Plin / transferencia) y su verificación por Gerencia
app.use('/api/app-payments', appPaymentRoutes);

// Videotutoriales y Beneficios: lectura para el cliente, administración solo GERENTE
app.use('/api/tutorials', tutorialRoutes);

// Servicios a domicilio (Lavado de Cocina): solicitud del cliente, coordinación de Base/Gerencia,
// atención del trabajador, pagos a caja y reportes. Tarifas solo GERENTE.
app.use('/api/home-services', homeServiceRoutes);

// Acceso a la App por WhatsApp: plantillas (GERENTE), envío/reenvío e historial (GERENTE y BASE)
app.use('/api/app-access', appAccessRoutes);

// ========================================
// RUTA DE PRUEBA
// ========================================
app.get('/api/ping', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW()');
    res.json({ status: 'ok', time: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// ========================================
// MANEJO DE ERRORES 404
// ========================================
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Ruta no encontrada'
  });
});

// ========================================
// MANEJADOR GLOBAL DE ERRORES
// ========================================
// Garantiza que cualquier error (incluidos los de multer: tamaño/tipo de
// archivo) se responda como JSON y no como HTML, evitando que el cliente
// reviente al hacer response.json() y muestre un error opaco.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  // Errores de multer
  if (err && (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE')) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'El archivo es demasiado grande.'
      : `Error al procesar el archivo: ${err.message}`;
    return res.status(400).json({ success: false, message, error: message });
  }

  console.error('Error no controlado:', err);
  const message = err?.message || 'Error interno del servidor';
  res.status(err?.status || 500).json({ success: false, message, error: message });
});

// ========================================
// INICIAR SERVIDOR
// ========================================
// Migración automática: asegurar allows_decimals en measurement_units
const ensureMeasurementUnitsDecimals = async () => {
  try {
    await pool.query(`
      UPDATE measurement_units SET allows_decimals = true
      WHERE code IN ('METRO', 'KILOGRAMO', 'LITRO') AND (allows_decimals IS NULL OR allows_decimals = false)
    `);
    await pool.query(`
      UPDATE measurement_units SET allows_decimals = false
      WHERE code NOT IN ('METRO', 'KILOGRAMO', 'LITRO') AND allows_decimals IS NULL
    `);
  } catch (err) {
    console.error('Error en migración measurement_units:', err.message);
  }
};
ensureMeasurementUnitsDecimals();

// Migración automática: crear tabla de documentos legales y sembrar defaults
const ensureLegalDocuments = async () => {
  try {
    await legalModel.ensureTable();
  } catch (err) {
    console.error('Error en migración legal_documents:', err.message);
  }
};
ensureLegalDocuments();

// Migración automática: horario de atención + columna orders.scheduled_at.
// El servidor espera a que termine (las consultas de pedidos leen scheduled_at);
// si falla se registra el error y el servidor arranca igual.
const ensureCustomerServiceSchema = async () => {
  try {
    await customerServiceModel.ensureSchema();
  } catch (err) {
    console.error('Error en migración customer_service_settings / orders.scheduled_at:', err.message);
  }
};

// Migración automática: perfil comercial del cliente (registro, crédito,
// comportamiento de pago), historial de modificaciones y vencimiento por crédito.
// El servidor espera a que termine (el listado de clientes lee estas columnas).
const ensureCustomerProfileSchema = async () => {
  try {
    await customerProfileSchema.ensureSchema();
  } catch (err) {
    console.error('Error en migración del perfil comercial de clientes:', err.message);
  }
};

// Migración automática: compras a proveedores, cuentas por pagar y vínculo con
// inventory_movements (purchase_id, empties_given). El servidor espera a que termine
// porque el registro de movimientos de inventario ya escribe esas columnas.
const ensurePurchaseSchema = async () => {
  try {
    await purchaseSchema.ensureSchema();
  } catch (err) {
    console.error('Error en migración de compras a proveedores (purchases):', err.message);
  }
};

// Migración automática: reglas de riesgo de cobranza y seguimiento del riesgo
// en customers (risk_*). Va después del perfil comercial (usa payment_behavior
// y customer_audit_log).
const ensureCreditRiskSchema = async () => {
  try {
    await creditRiskModel.ensureSchema();
  } catch (err) {
    console.error('Error en migración de riesgo de cobranza:', err.message);
  }
};

// Migración automática: categorías de producto (CHECK de products/brands.product_type).
// Va primero: es independiente y el registro de productos/marcas de la categoría
// nueva (Limpieza del hogar) depende de ella.
const ensureProductTypeSchema = async () => {
  try {
    await productTypeSchema.ensureSchema();
  } catch (err) {
    console.error('Error en migración de categorías de producto (product_type):', err.message);
  }
};

ensureProductTypeSchema()
  .then(ensureCustomerServiceSchema)
  .then(ensureCustomerProfileSchema)
  .then(ensurePurchaseSchema)
  .then(ensureCreditRiskSchema)
  // Reporte de utilidad: tipo de costo de las categorías de gasto y origen de los
  // ajustes manuales de la billetera Ganagas (el reporte y los ajustes los leen / escriben)
  .then(async () => {
    try {
      await profitReportSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración del reporte de utilidad:', err.message);
    }
  })
  .then(async () => {
    try {
      await specialPriceAdjustmentModel.ensureSchema();
    } catch (err) {
      console.error('Error en migración de ajustes masivos de precios especiales:', err.message);
    }
  })
  // Ajuste manual de precios especiales por grupos: procesos, avance por cliente e historial
  .then(async () => {
    try {
      await specialPriceCampaignModel.ensureSchema();
    } catch (err) {
      console.error('Error en migración del ajuste manual de precios especiales:', err.message);
    }
  })
  // Registro técnico de mantenimiento: tipos de servicio + checklist, catálogos, equipos del
  // cliente, repuestos usados y columnas nuevas del servicio (el formulario del repartidor las lee).
  .then(async () => {
    try {
      await maintenanceTechSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración del registro técnico de mantenimiento:', err.message);
    }
  })
  // Cobro y devolución unificados del repartidor: encabezado de operación y vínculo con los
  // movimientos de dinero y envases (las devoluciones ya escriben collection_operation_id).
  .then(async () => {
    try {
      await collectionOperationSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración de cobro y devolución unificados:', err.message);
    }
  })
  // Recuperación de contraseña: cuenta de correo de envío (GERENTE) y enlaces únicos.
  .then(async () => {
    try {
      await emailSettingsModel.ensureSchema();
      await passwordResetModel.ensureSchema();
    } catch (err) {
      console.error('Error en migración de recuperación de contraseña (email_settings / password_reset_tokens):', err.message);
    }
  })
  // Pagos desde la App del cliente: app_payments (+ historial), interruptor general y
  // payment_method_configs.app_enabled. Las consultas de pedidos y la entrega los leen.
  .then(async () => {
    try {
      await appPaymentSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración de pagos desde la App (app_payments):', err.message);
    }
  })
  // Videotutoriales y Beneficios: secciones y contenidos que publica Gerencia para la App.
  .then(async () => {
    try {
      await tutorialSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración de videotutoriales (tutorial_sections / tutorials):', err.message);
    }
  })
  // Balones que usa cada cliente por cocina (etiqueta «BALÓN QUE USAS» en la tienda de la App).
  .then(async () => {
    try {
      await customerKitchenBalloonModel.ensureSchema();
    } catch (err) {
      console.error('Error en migración de balones por cocina (customer_kitchen_balloons):', err.message);
    }
  })
  // Acceso a la App por WhatsApp: plantillas, envíos y users.first_login_at (cuenta activada).
  // El listado de clientes lee estas tablas: el servidor espera a que termine.
  .then(async () => {
    try {
      await appAccessSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración del acceso a la App (app_access_* / first_login_at):', err.message);
    }
  })
  // Servicios a domicilio (Lavado de Cocina): tarifas, solicitudes, historial y pagos.
  .then(async () => {
    try {
      await homeServiceSchema.ensureSchema();
    } catch (err) {
      console.error('Error en migración de servicios a domicilio (home_service_*):', err.message);
    }
  })
  .then(() => server.listen(PORT, () => {
  const { dbInfo, isLocalDb, isDockerNetwork } = pool;
  const env = isProduction
    ? (isDockerNetwork ? 'PRODUCCION (Docker/OVH)' : 'PRODUCCION (Railway)')
    : 'DESARROLLO LOCAL';
  const dbLabel = isLocalDb ? 'LOCAL' : (isDockerNetwork ? 'DOCKER' : 'REMOTA');

  console.log('');
  console.log('============================================================');
  console.log('  ALO GANAGAS - Backend API');
  console.log('============================================================');
  console.log(`  Entorno:    ${env}`);
  console.log(`  Servidor:   http://localhost:${PORT}`);
  console.log(`  Base datos: ${dbLabel} -> ${dbInfo.host}:${dbInfo.port}/${dbInfo.name}`);
  console.log(`  Socket.IO:  habilitado`);
  console.log(`  CORS:       ${getAllowedOrigins().join(', ')}`);
  console.log('============================================================');

  if (!isProduction && isLocalDb) {
    console.log('  >>> Trabajando en LOCAL - Railway NO se ve afectado <<<');
  }

  console.log('');

  // Iniciar scheduler de bonos de cumpleanos
  birthdayScheduler.start();

  // Reevaluación periódica del riesgo de cobranza
  creditRiskScheduler.start();

  // Iniciar worker de reintentos de notificaciones FCM fallidas
  notificationRetryWorker.start().catch((err) => {
    console.error('[notification-retry-worker] No se pudo iniciar:', err.message);
  });
}));
