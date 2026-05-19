const orderPaymentModel = require('../models/orderPaymentModel');

/**
 * Obtener pagos de un pedido
 */
const getByOrderId = async (req, res) => {
  try {
    const { orderId } = req.params;
    const payments = await orderPaymentModel.getByOrderId(orderId);
    res.json({ success: true, data: payments });
  } catch (error) {
    console.error('Error en getByOrderId payments:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pago por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const payment = await orderPaymentModel.getById(id);

    if (!payment) {
      return res.status(404).json({ success: false, message: 'Pago no encontrado' });
    }

    res.json({ success: true, data: payment });
  } catch (error) {
    console.error('Error en getById payment:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener resumen de pagos por método
 */
const getSummaryByMethod = async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    const summary = await orderPaymentModel.getSummaryByMethod(date_from, date_to);
    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getSummaryByMethod:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pagos FISE con DNI
 */
const getFisePaymentsWithDni = async (req, res) => {
  try {
    const { date_from, date_to } = req.query;
    const payments = await orderPaymentModel.getFisePaymentsWithDni(date_from, date_to);
    res.json({ success: true, data: payments });
  } catch (error) {
    console.error('Error en getFisePaymentsWithDni:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Actualizar pago
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const payment = await orderPaymentModel.update(id, req.body, userId);

    if (!payment) {
      return res.status(404).json({ success: false, message: 'Pago no encontrado' });
    }

    res.json({ success: true, data: payment, message: 'Pago actualizado exitosamente' });
  } catch (error) {
    console.error('Error en update payment:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar pago
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const payment = await orderPaymentModel.remove(id, userId);

    if (!payment) {
      return res.status(404).json({ success: false, message: 'Pago no encontrado' });
    }

    res.json({ success: true, data: payment, message: 'Pago eliminado exitosamente' });
  } catch (error) {
    console.error('Error en remove payment:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getByOrderId,
  getById,
  getSummaryByMethod,
  getFisePaymentsWithDni,
  update,
  remove
};
