const express = require('express');
const router = express.Router();
const repartidorController = require('../controllers/repartidorController');
const authMiddleware = require('../middleware/authMiddleware');

// Todas las rutas requieren autenticación
router.use(authMiddleware);

// ========================================
// RESUMEN Y DASHBOARD
// ========================================

// Obtener resumen del día
router.get('/summary', repartidorController.getSummary);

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

// Completar servicio de mantenimiento
router.post('/maintenance/:id/complete', repartidorController.completeService);

module.exports = router;
