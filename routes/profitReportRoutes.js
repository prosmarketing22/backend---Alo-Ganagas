const express = require('express');
const router = express.Router();
const profitReportController = require('../controllers/profitReportController');
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

// Todas las rutas requieren autenticación y rol GERENTE
router.use(verificarToken);
router.use(verificarRol('GERENTE'));

// GET /api/profit-reports/by-product - Utilidad por producto
router.get('/by-product', profitReportController.getByProduct);

// GET /api/profit-reports/by-brand - Utilidad por marca
router.get('/by-brand', profitReportController.getByBrand);

// GET /api/profit-reports/by-type - Utilidad por tipo de producto
router.get('/by-type', profitReportController.getByProductType);

// GET /api/profit-reports/summary - Resumen general
router.get('/summary', profitReportController.getSummary);

module.exports = router;
