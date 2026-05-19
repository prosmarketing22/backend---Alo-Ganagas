const express = require('express');
const router = express.Router();
const dashboardGerenteController = require('../controllers/dashboardGerenteController');
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

/**
 * Todas las rutas están protegidas por:
 * 1. verificarToken: valida que el usuario esté autenticado
 * 2. verificarRol('GERENTE'): valida que el rol sea GERENTE
 */

// Dashboard completo (combinado) - Endpoint principal
router.get('/', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getDashboardCompleto);

// KPIs principales
router.get('/kpis', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getKPIs);

// Ventas mensuales (últimos 6 meses)
router.get('/ventas-mensuales', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getVentasMensuales);

// Operaciones pendientes
router.get('/operaciones', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getOperacionesPendientes);

// Alertas críticas
router.get('/alertas', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getAlertas);

// Top productos más vendidos
router.get('/top-productos', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getTopProductos);

// Top clientes con más compras
router.get('/top-clientes', verificarToken, verificarRol('GERENTE'), dashboardGerenteController.getTopClientes);

module.exports = router;
