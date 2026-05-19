const dashboardModel = require('../models/dashboardModel');

/**
 * Obtener pedidos pendientes
 */
const getPendingOrders = async (req, res) => {
  try {
    const orders = await dashboardModel.getPendingOrders();
    res.json({
      success: true,
      data: orders,
      count: orders.length
    });
  } catch (error) {
    console.error('Error en getPendingOrders:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener pedidos pendientes'
    });
  }
};

/**
 * Obtener estado de repartidores
 */
const getDeliverersStatus = async (req, res) => {
  try {
    const deliverers = await dashboardModel.getDeliverersStatus();
    res.json({
      success: true,
      data: deliverers,
      count: deliverers.length
    });
  } catch (error) {
    console.error('Error en getDeliverersStatus:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener estado de repartidores'
    });
  }
};

/**
 * Obtener resumen de stock
 */
const getStockSummary = async (req, res) => {
  try {
    const stock = await dashboardModel.getStockSummary();
    res.json({
      success: true,
      data: stock,
      count: stock.length
    });
  } catch (error) {
    console.error('Error en getStockSummary:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener resumen de stock'
    });
  }
};

/**
 * Obtener pedidos activos en seguimiento
 */
const getActiveOrders = async (req, res) => {
  try {
    const orders = await dashboardModel.getActiveOrders();
    res.json({
      success: true,
      data: orders,
      count: orders.length
    });
  } catch (error) {
    console.error('Error en getActiveOrders:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener pedidos activos'
    });
  }
};

/**
 * Obtener estadísticas generales del dashboard
 */
const getDashboardStats = async (req, res) => {
  try {
    const stats = await dashboardModel.getDashboardStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error en getDashboardStats:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener estadísticas del dashboard'
    });
  }
};

/**
 * Obtener datos base del dashboard (combinado)
 */
const getBaseDashboard = async (req, res) => {
  try {
    const data = await dashboardModel.getBaseDashboard();
    res.json({
      success: true,
      data
    });
  } catch (error) {
    console.error('Error en getBaseDashboard:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener datos del dashboard'
    });
  }
};

module.exports = {
  getPendingOrders,
  getDeliverersStatus,
  getStockSummary,
  getActiveOrders,
  getDashboardStats,
  getBaseDashboard
};
