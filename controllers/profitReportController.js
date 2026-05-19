const profitReportModel = require('../models/profitReportModel');

/**
 * Obtener reporte de utilidad por producto
 */
const getByProduct = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      product_id: req.query.product_id,
      brand_id: req.query.brand_id,
      product_type: req.query.product_type,
      page: req.query.page || 1,
      limit: req.query.limit || 20
    };

    const result = await profitReportModel.getByProduct(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getByProduct profit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener reporte de utilidad por producto'
    });
  }
};

/**
 * Obtener reporte de utilidad por marca
 */
const getByBrand = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const data = await profitReportModel.getByBrand(filters);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error en getByBrand profit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener reporte por marca'
    });
  }
};

/**
 * Obtener reporte de utilidad por tipo de producto
 */
const getByProductType = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const data = await profitReportModel.getByProductType(filters);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error en getByProductType profit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener reporte por tipo'
    });
  }
};

/**
 * Obtener resumen general de utilidades
 */
const getSummary = async (req, res) => {
  try {
    const filters = {
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const data = await profitReportModel.getSummary(filters);
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error en getSummary profit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener resumen de utilidades'
    });
  }
};

module.exports = {
  getByProduct,
  getByBrand,
  getByProductType,
  getSummary
};
