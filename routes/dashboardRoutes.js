const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const verificarToken = require('../middleware/authMiddleware');

router.get('/base', verificarToken, dashboardController.getBaseDashboard);
router.get('/pending-orders', verificarToken, dashboardController.getPendingOrders);
router.get('/deliverers-status', verificarToken, dashboardController.getDeliverersStatus);
router.get('/stock-summary', verificarToken, dashboardController.getStockSummary);
router.get('/active-orders', verificarToken, dashboardController.getActiveOrders);
router.get('/stats', verificarToken, dashboardController.getDashboardStats);

module.exports = router;
