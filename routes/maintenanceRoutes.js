const express = require('express');
const router = express.Router();
const maintenanceController = require('../controllers/maintenanceController');
const maintenanceTechController = require('../controllers/maintenanceTechController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

/**
 * RUTAS EXTRAS (estadísticas y técnicos)
 */
router.get('/stats', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.getMaintenanceStats);
router.get('/technicians', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.getAvailableTechnicians);

/**
 * REGISTRO TÉCNICO: configuración del formulario del repartidor
 * (tipos de servicio con su checklist + catálogos). Edita solo GERENTE.
 */
router.get('/config', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.getConfig);
router.put('/config/settings', verificarToken, verificarRoles('GERENTE'), maintenanceTechController.updateSettings);
router.post('/config/types', verificarToken, verificarRoles('GERENTE'), maintenanceTechController.createType);
router.put('/config/types/order', verificarToken, verificarRoles('GERENTE'), maintenanceTechController.reorderTypes);
router.put('/config/types/:id', verificarToken, verificarRoles('GERENTE'), maintenanceTechController.updateType);
router.delete('/config/types/:id', verificarToken, verificarRoles('GERENTE'), maintenanceTechController.deleteType);

/**
 * REPORTES DE MANTENIMIENTO (Gerencia y Base)
 */
router.get('/reports', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.getReports);
router.get('/calendar', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.getCalendar);
router.get('/customers/:customerId/equipment', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.getCustomerEquipment);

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
 * MAINTENANCE SERVICES (Servicios realizados: historial por cliente y equipo)
 */
router.get('/services', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.listServices);
router.get('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.getServiceDetail);
router.put('/services/:id/follow-up/resolve', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceTechController.resolveFollowUp);
router.post('/services', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.createService);
router.put('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), maintenanceController.updateService);
router.delete('/services/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), maintenanceController.deleteService);

module.exports = router;
