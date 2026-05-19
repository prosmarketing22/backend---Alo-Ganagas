const salesHistoryModel = require('../models/salesHistoryModel');

/**
 * Obtener historial de ventas con filtros
 */
const getHistory = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      customer_id: req.query.customer_id,
      deliverer_id: req.query.deliverer_id,
      payment_method: req.query.payment_method,
      order_status: req.query.order_status,
      search: req.query.search
    };

    const result = await salesHistoryModel.getHistory(filters);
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
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      customer_id: req.query.customer_id,
      deliverer_id: req.query.deliverer_id,
      payment_method: req.query.payment_method,
      order_status: req.query.order_status
    };

    const data = await salesHistoryModel.getExportData(filters);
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
  getSummary,
  getDetailById,
  exportData
};
