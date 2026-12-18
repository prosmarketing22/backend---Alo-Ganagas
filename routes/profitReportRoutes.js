const express = require('express');
const router = express.Router();
const profitReportController = require('../controllers/profitReportController');
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

// Todas las rutas requieren autenticación y rol GERENTE
router.use(verificarToken);
router.use(verificarRol('GERENTE'));

// GET /api/profit-reports/filters - Catálogos de los filtros
router.get('/filters', profitReportController.getFilterOptions);

// GET /api/profit-reports/activities - Utilidad General por actividad (GLP, agua, accesorios, limpieza, servicios)
router.get('/activities', profitReportController.getActivities);

// GET /api/profit-reports/summary - Tarjetas del período (ventas, costo, bonos, gastos, utilidad, margen)
router.get('/summary', profitReportController.getSummary);

// GET /api/profit-reports/by-product - Utilidad por producto
router.get('/by-product', profitReportController.getByProduct);

// GET /api/profit-reports/orders - Detalle de ventas (utilidad por pedido)
router.get('/orders', profitReportController.getOrders);

// GET /api/profit-reports/orders/:id - Desglose de la utilidad de un pedido
router.get('/orders/:id', profitReportController.getOrderDetail);

// GET /api/profit-reports/bonuses - Bonos Ganagas (generados, utilizados, saldo pendiente)
router.get('/bonuses', profitReportController.getBonuses);

// GET /api/profit-reports/expenses - Otros costos y gastos (gastos de caja prorrateados)
router.get('/expenses', profitReportController.getExpenses);

// GET /api/profit-reports/export - Reporte completo para Exportar a Excel
router.get('/export', profitReportController.getExport);

module.exports = router;
