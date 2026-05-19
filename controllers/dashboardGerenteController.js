const dashboardGerenteModel = require('../models/dashboardGerenteModel');

/**
 * Obtener KPIs principales del dashboard ejecutivo
 * GET /api/dashboard-gerente/kpis
 */
const getKPIs = async (req, res) => {
  try {
    const kpis = await dashboardGerenteModel.getKPIs();
    res.json({
      success: true,
      data: kpis
    });
  } catch (error) {
    console.error('Error en getKPIs:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener KPIs del dashboard'
    });
  }
};

/**
 * Obtener datos de ventas mensuales
 * GET /api/dashboard-gerente/ventas-mensuales
 */
const getVentasMensuales = async (req, res) => {
  try {
    const ventas = await dashboardGerenteModel.getVentasMensuales();
    res.json({
      success: true,
      data: ventas,
      count: ventas.length
    });
  } catch (error) {
    console.error('Error en getVentasMensuales:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener ventas mensuales'
    });
  }
};

/**
 * Obtener operaciones pendientes
 * GET /api/dashboard-gerente/operaciones
 */
const getOperacionesPendientes = async (req, res) => {
  try {
    const operaciones = await dashboardGerenteModel.getOperacionesPendientes();
    res.json({
      success: true,
      data: operaciones
    });
  } catch (error) {
    console.error('Error en getOperacionesPendientes:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener operaciones pendientes'
    });
  }
};

/**
 * Obtener alertas críticas
 * GET /api/dashboard-gerente/alertas
 */
const getAlertas = async (req, res) => {
  try {
    const alertas = await dashboardGerenteModel.getAlertas();
    res.json({
      success: true,
      data: alertas
    });
  } catch (error) {
    console.error('Error en getAlertas:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener alertas'
    });
  }
};

/**
 * Obtener top productos más vendidos
 * GET /api/dashboard-gerente/top-productos
 * Query params: limit (opcional, default 5)
 */
const getTopProductos = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 5;
    const productos = await dashboardGerenteModel.getTopProductos(limit);
    res.json({
      success: true,
      data: productos,
      count: productos.length
    });
  } catch (error) {
    console.error('Error en getTopProductos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener top productos'
    });
  }
};

/**
 * Obtener top clientes con más compras
 * GET /api/dashboard-gerente/top-clientes
 * Query params: limit (opcional, default 5)
 */
const getTopClientes = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 5;
    const clientes = await dashboardGerenteModel.getTopClientes(limit);
    res.json({
      success: true,
      data: clientes,
      count: clientes.length
    });
  } catch (error) {
    console.error('Error en getTopClientes:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener top clientes'
    });
  }
};

/**
 * Obtener dashboard completo (combinado)
 * GET /api/dashboard-gerente
 */
const getDashboardCompleto = async (req, res) => {
  try {
    console.log('getDashboardCompleto - Iniciando carga del dashboard...');
    const dashboard = await dashboardGerenteModel.getDashboardCompleto();
    console.log('getDashboardCompleto - Dashboard cargado exitosamente');
    res.json({
      success: true,
      data: dashboard
    });
  } catch (error) {
    console.error('Error en getDashboardCompleto:', error.message);
    console.error('Stack:', error.stack);
    res.status(500).json({
      success: false,
      error: 'Error al obtener dashboard completo',
      details: error.message
    });
  }
};

module.exports = {
  getKPIs,
  getVentasMensuales,
  getOperacionesPendientes,
  getAlertas,
  getTopProductos,
  getTopClientes,
  getDashboardCompleto
};
