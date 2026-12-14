const express = require('express');
const multer = require('multer');
const router = express.Router();
const repartidorController = require('../controllers/repartidorController');
const maintenanceTechController = require('../controllers/maintenanceTechController');
const authMiddleware = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Fotos del servicio (antes / problema / después) y firma del cliente: en memoria y luego a S3.
// Las fotos de cámara se comprimen en el celular antes de subir; el límite es solo una red de seguridad.
const uploadServicePhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) return cb(null, true);
    const error = new Error('Solo se permiten imágenes (JPG, PNG o WEBP)');
    error.status = 400;
    cb(error, false);
  }
}).single('photo');

// Todas las rutas requieren autenticación
router.use(authMiddleware);

// ========================================
// RESUMEN Y DASHBOARD
// ========================================

// Obtener resumen del día
router.get('/summary', repartidorController.getSummary);

// ========================================
// HISTORIAL DE PEDIDOS (solo lectura)
// ========================================

// Mis entregas / Todas las entregas, con búsqueda universal y filtros
router.get('/delivery-history', verificarRoles('REPARTIDOR'), repartidorController.getDeliveryHistory);

// Opciones de filtros (repartidores y productos)
router.get('/delivery-history/options', verificarRoles('REPARTIDOR'), repartidorController.getDeliveryHistoryOptions);

// ========================================
// CUADRE DE INVENTARIO (solo lectura)
// ========================================

// Llenos por marca/tipo, vacíos, préstamos y stock en sistema por producto (sin rutas de escritura)
router.get('/inventory', verificarRoles('REPARTIDOR'), repartidorController.getInventoryControl);

// ========================================
// GESTIÓN DE PRÉSTAMOS (ENVASES)
// ========================================

// Obtener almacenes disponibles para devolución
router.get('/warehouses', repartidorController.getActiveWarehouses);

// Obtener todos los préstamos pendientes
router.get('/loans/pending', repartidorController.getPendingLoans);

// Buscar préstamos por término
router.get('/loans/search', repartidorController.searchLoans);

// Registrar devolución de préstamos
router.post('/loans/return', repartidorController.registerReturn);

// Obtener historial de préstamos de un cliente
router.get('/loans/customer/:customerId/history', repartidorController.getCustomerLoanHistory);

// ========================================
// GESTIÓN DE MANTENIMIENTOS
// ========================================

// Obtener mantenimientos disponibles para autoasignacion
router.get('/maintenance/available', repartidorController.getAvailableSchedules);

// Obtener mantenimientos programados del técnico
router.get('/maintenance/my-schedules', repartidorController.getMySchedules);

// Autoasignacion de mantenimiento
router.put('/maintenance/:id/self-assign', repartidorController.selfAssignSchedule);

// Iniciar servicio de mantenimiento
router.put('/maintenance/:id/start', repartidorController.startService);

// Formulario técnico: tipos de servicio con checklist, catálogos, equipos del cliente y repuestos
router.get('/maintenance/:id/form', verificarRoles('REPARTIDOR'), maintenanceTechController.getTechnicianForm);

// Subir foto del servicio o firma del cliente (campo "photo", body.slot = ANTES|PROBLEMA|DESPUES|FIRMA)
router.post('/maintenance/:id/photos', verificarRoles('REPARTIDOR'), uploadServicePhoto, maintenanceTechController.uploadServicePhoto);

// Completar servicio de mantenimiento (registro técnico completo, en una transacción)
router.post('/maintenance/:id/complete', verificarRoles('REPARTIDOR'), maintenanceTechController.completeService);

module.exports = router;
