const salesHistoryModel = require('../models/salesHistoryModel');

/**
 * Obtener historial de ventas con filtros (un registro por pedido con sus productos).
 * Filtros: customer_id, product_ids (lista separada por comas), sale_type
 * (COMPLETO | RECARGA | NORMAL), date_from, date_to (YYYY-MM-DD, hora Lima),
 * order_status, payment_status (paid | pending), deliverer_id, search, page, limit.
 */
const getHistory = async (req, res) => {
  try {
    const result = await salesHistoryModel.getHistory(req.query);
    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getHistory:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener historial de ventas'
    });
  }
};

/**
 * Totales del historial (tarjetas) con los mismos filtros del listado
 * y el resumen del cliente cuando se filtra por uno.
 */
const getStats = async (req, res) => {
  try {
    const stats = await salesHistoryModel.getStats(req.query);
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error en getStats:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los totales del historial de ventas'
    });
  }
};

/**
 * Obtener resumen de cobros por período
 */
const getSummary = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      deliverer_id: req.query.deliverer_id,
      payment_method: req.query.payment_method
    };

    const summary = await salesHistoryModel.getSummary(filters);
    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    console.error('Error en getSummary:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener resumen de ventas'
    });
  }
};

/**
 * Obtener detalle de una venta
 */
const getDetailById = async (req, res) => {
  try {
    const { id } = req.params;
    const detail = await salesHistoryModel.getDetailById(id);

    if (!detail) {
      return res.status(404).json({
        success: false,
        error: 'Venta no encontrada'
      });
    }

    res.json({
      success: true,
      data: detail
    });
  } catch (error) {
    console.error('Error en getDetailById:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener detalle de venta'
    });
  }
};

/**
 * Exportar datos a Excel/CSV
 */
const exportData = async (req, res) => {
  try {
    const data = await salesHistoryModel.getExportData(req.query);
    res.json({
      success: true,
      data: data,
      count: data.length
    });
  } catch (error) {
    console.error('Error en exportData:', error);
    res.status(500).json({
      success: false,
      error: 'Error al exportar datos'
    });
  }
};

module.exports = {
  getHistory,
  getStats,
  getSummary,
  getDetailById,
  exportData
};
