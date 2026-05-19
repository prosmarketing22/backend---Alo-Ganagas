const express = require('express');
const router = express.Router();
const ganagasController = require('../controllers/ganagasController');
const authMiddleware = require('../middleware/authMiddleware');

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Rutas de dashboard y resumen (antes de :id)
router.get('/summary', ganagasController.getSummary);
router.get('/statistics', ganagasController.getStatistics);
router.get('/recent', ganagasController.getRecentMovements);
router.get('/birthdays', ganagasController.getBirthdayCustomers);

// Acciones especiales
router.post('/birthday-bonus', ganagasController.grantBirthdayBonus);
router.post('/adjustment', ganagasController.registerManualAdjustment);

// Rutas de cliente especifico
router.get('/customer/:id/history', ganagasController.getCustomerHistory);
router.get('/customer/:id/balance', ganagasController.getCustomerBalance);
router.get('/customer/:id/validate', ganagasController.validateBalanceUsage);

module.exports = router;
