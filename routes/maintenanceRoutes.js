const express = require('express');
const router = express.Router();
const maintenanceController = require('../controllers/maintenanceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

/**
 * RUTAS EXTRAS (estadísticas y técnicos)
 */
router.get('/stats', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.getMaintenanceStats);
router.get('/technicians', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.getAvailableTechnicians);

/**
 * MAINTENANCE REQUESTS (Solicitudes - solo lectura, las crea el cliente desde el portal)
 */
router.get('/requests', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.getAllRequests);
router.get('/requests/:id', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.getRequestById);

/**
 * MAINTENANCE SCHEDULES (Programación)
 */
router.get('/schedules', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.getAllSchedules);
router.get('/schedules/:id', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.getScheduleById);
router.post('/schedules', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.createSchedule);
router.put('/schedules/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.updateSchedule);
router.delete('/schedules/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.deleteSchedule);

/**
 * MAINTENANCE SERVICES (Servicios realizados)
 */
router.get('/services', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.getAllServices);
router.get('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.getServiceById);
router.post('/services', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.createService);
router.put('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.updateService);
router.delete('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.deleteService);

module.exports = router;
