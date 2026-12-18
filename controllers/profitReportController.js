const profitReportModel = require('../models/profitReportModel');

/**
 * Reporte de utilidad (solo GERENTE).
 * Todos los endpoints aceptan los mismos filtros por query string:
 * date_from, date_to (YYYY-MM-DD, hora de Lima), product_ids, product_type, balloon_type,
 * brand_id, customer_id, staff_id (base o repartidor), order_status, bonus_concept,
 * reward_origin. Ver models/profitReportModel.js para las reglas de cálculo.
 */
const handle = (label, run) => async (req, res) => {
  try {
    const filters = profitReportModel.normalizeFilters(req.query);
    const result = await run(filters, req);
    if (result === null) {
      return res.status(404).json({ success: false, error: 'Registro no encontrado' });
    }
    res.json({ success: true, ...result });
  } catch (error) {
    console.error(`Error en reporte de utilidad (${label}):`, error);
    res.status(500).json({ success: false, error: `Error al obtener ${label}` });
  }
};

/** GET /summary - Tarjetas del período */
const getSummary = handle('el resumen de utilidad', async (filters) => ({
  data: await profitReportModel.getSummary(filters),
  filters
}));

/** GET /by-product - Utilidad por producto */
const getByProduct = handle('la utilidad por producto', async (filters) => ({
  data: await profitReportModel.getByProduct(filters)
}));

/** GET /orders - Detalle de ventas (utilidad por pedido) */
const getOrders = handle('el detalle de ventas', async (filters) =>
  profitReportModel.getOrders(filters)
);

/** GET /orders/:id - Desglose de un pedido */
const getOrderDetail = handle('el detalle del pedido', async (filters, req) => {
  const orderId = parseInt(req.params.id, 10);
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  const data = await profitReportModel.getOrderDetail(orderId);
  return data ? { data } : null;
});

/** GET /bonuses - Bonos Ganagas generados, utilizados y saldo pendiente */
const getBonuses = handle('los bonos Ganagas', async (filters) => {
  const { pagination, ...data } = await profitReportModel.getBonuses(filters);
  return { data, pagination };
});

/** GET /expenses - Otros costos y gastos (gastos de caja prorrateados) */
const getExpenses = handle('los otros costos y gastos', async (filters) => ({
  data: await profitReportModel.getExpenses(filters)
}));

/** GET /activities - Utilidad General por actividad (productos por tipo + servicios a domicilio) */
const getActivities = handle('la utilidad general', async (filters) => ({
  data: await profitReportModel.getActivities(filters),
  filters
}));

/** GET /filters - Catálogos de los filtros */
const getFilterOptions = handle('los filtros del reporte', async () => ({
  data: await profitReportModel.getFilterOptions()
}));

/** GET /export - Reporte completo para Excel */
const getExport = handle('la exportación del reporte', async (filters) => ({
  data: await profitReportModel.getExport(filters),
  filters
}));

module.exports = {
  getSummary,
  getByProduct,
  getOrders,
  getOrderDetail,
  getBonuses,
  getExpenses,
  getFilterOptions,
  getActivities,
  getExport
};
