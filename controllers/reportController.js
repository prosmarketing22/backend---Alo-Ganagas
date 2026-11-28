const reportModel = require('../models/reportModel');

// ============================================================
// REPORTES (Solo GERENTE)
// ============================================================

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const buildHandler = (label, loader) => async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    if ((date_from && !DATE_REGEX.test(date_from)) || (date_to && !DATE_REGEX.test(date_to))) {
      return res.status(400).json({ success: false, error: 'Las fechas deben tener formato YYYY-MM-DD' });
    }
    const data = await loader(req.query);
    res.json({ success: true, data });
  } catch (error) {
    console.error(`Error en reporte de ${label}:`, error);
    res.status(500).json({ success: false, error: `Error al generar el reporte de ${label}` });
  }
};

module.exports = {
  getPaymentBehavior: buildHandler('cobranza', reportModel.getPaymentBehaviorReport),
  getCredits: buildHandler('créditos y pagos', reportModel.getCreditsReport),
  getWallet: buildHandler('billetera Ganagas', reportModel.getWalletReport),
  getCustomers: buildHandler('clientes', reportModel.getCustomersReport),
  getSales: buildHandler('ventas', reportModel.getSalesReport),
  getPurchaseFrequency: buildHandler('frecuencia de compra', reportModel.getPurchaseFrequencyReport),
  getCustomerProducts: buildHandler('productos por cliente', reportModel.getCustomerProductsReport)
};
