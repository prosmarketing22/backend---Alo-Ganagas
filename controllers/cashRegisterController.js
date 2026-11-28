const cashRegisterModel = require('../models/cashRegisterModel');

/**
 * CONTROLADOR DE CAJA DE MOTORIZADOS
 */

/**
 * Obtener caja activa del usuario actual
 */
const getMyActiveRegister = async (req, res) => {
  try {
    const userId = req.user?.id;
    const register = await cashRegisterModel.getActiveByUserId(userId);

    res.json({
      success: true,
      data: register,
      hasOpenRegister: !!register
    });
  } catch (error) {
    console.error('Error en getMyActiveRegister:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Verificar si el usuario tiene caja abierta
 */
const checkOpenRegister = async (req, res) => {
  try {
    const userId = req.params.userId || req.user?.id;
    const hasOpen = await cashRegisterModel.hasOpenRegister(userId);

    res.json({
      success: true,
      hasOpenRegister: hasOpen
    });
  } catch (error) {
    console.error('Error en checkOpenRegister:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Abrir nueva caja
 */
const openRegister = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { user_id, opening_balances, notes } = req.body;

    // Si no se especifica user_id, usar el usuario actual (motorizado abriendo su propia caja)
    const targetUserId = user_id || userId;

    const register = await cashRegisterModel.openRegister({
      user_id: targetUserId,
      opening_balances,
      notes
    }, userId);

    res.status(201).json({
      success: true,
      data: register,
      message: 'Caja abierta exitosamente'
    });
  } catch (error) {
    console.error('Error en openRegister:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener caja por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const register = await cashRegisterModel.getById(id);

    if (!register) {
      return res.status(404).json({ success: false, message: 'Caja no encontrada' });
    }

    res.json({ success: true, data: register });
  } catch (error) {
    console.error('Error en getById cash register:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar gasto
 */
const registerExpense = async (req, res) => {
  try {
    const userId = req.user?.id;

    // Parsear datos que pueden venir como strings desde FormData
    const expenseData = {
      cash_register_id: parseInt(req.body.cash_register_id),
      category_id: parseInt(req.body.category_id),
      payment_method: req.body.payment_method || 'EFECTIVO',
      amount: parseFloat(req.body.amount),
      description: req.body.description || null,
      voucher_path: req.body.voucher_path || null
    };

    // Validar que category_id sea valido
    if (!expenseData.category_id || isNaN(expenseData.category_id)) {
      return res.status(400).json({ success: false, message: 'Debe seleccionar una categoria valida' });
    }

    if (!expenseData.amount || isNaN(expenseData.amount) || expenseData.amount <= 0) {
      return res.status(400).json({ success: false, message: 'El monto debe ser mayor a 0' });
    }

    if (!expenseData.voucher_path) {
      return res.status(400).json({ success: false, message: 'Debe adjuntar el comprobante del gasto' });
    }

    const expense = await cashRegisterModel.registerExpense(expenseData, userId);

    res.status(201).json({
      success: true,
      data: expense,
      message: 'Gasto registrado exitosamente'
    });
  } catch (error) {
    console.error('Error en registerExpense:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar gasto
 */
const deleteExpense = async (req, res) => {
  try {
    const { expenseId } = req.params;
    const userId = req.user?.id;

    const result = await cashRegisterModel.deleteExpense(expenseId, userId);
    res.json(result);
  } catch (error) {
    console.error('Error en deleteExpense:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Cerrar caja
 */
const closeRegister = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const register = await cashRegisterModel.closeRegister(id, req.body, userId);

    res.json({
      success: true,
      data: register,
      message: register.register_status === 'CERRADA'
        ? 'Caja cerrada exitosamente'
        : 'Caja cerrada con diferencia. Pendiente de aprobación.'
    });
  } catch (error) {
    console.error('Error en closeRegister:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Aprobar caja (gerente/base)
 */
const approveRegister = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const register = await cashRegisterModel.approveRegister(id, req.body, userId);

    res.json({
      success: true,
      data: register,
      message: 'Caja aprobada exitosamente'
    });
  } catch (error) {
    console.error('Error en approveRegister:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Observar caja (gerente/base)
 */
const observeRegister = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!req.body.observation_message) {
      return res.status(400).json({
        success: false,
        message: 'Debe proporcionar un mensaje de observación'
      });
    }

    const register = await cashRegisterModel.observeRegister(id, req.body, userId);

    res.json({
      success: true,
      data: register,
      message: 'Observación registrada'
    });
  } catch (error) {
    console.error('Error en observeRegister:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Agregar justificación (motorizado)
 */
const addJustification = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!req.body.message) {
      return res.status(400).json({
        success: false,
        message: 'Debe proporcionar un mensaje de justificación'
      });
    }

    const register = await cashRegisterModel.addJustification(id, req.body, userId);

    res.json({
      success: true,
      data: register,
      message: 'Justificación enviada'
    });
  } catch (error) {
    console.error('Error en addJustification:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener todas las cajas con filtros
 */
const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      user_id: req.query.user_id,
      register_status: req.query.register_status,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      search: req.query.search
    };

    const result = await cashRegisterModel.getAll(filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getAll cash registers:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener historial de cajas del usuario actual
 */
const getMyHistory = async (req, res) => {
  try {
    const userId = req.user?.id;
    const limit = parseInt(req.query.limit) || 10;

    const history = await cashRegisterModel.getHistoryByUserId(userId, limit);
    res.json({ success: true, data: history });
  } catch (error) {
    console.error('Error en getMyHistory:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener cajas pendientes de aprobación
 */
const getPendingApproval = async (req, res) => {
  try {
    const registers = await cashRegisterModel.getPendingApproval();
    res.json({ success: true, data: registers });
  } catch (error) {
    console.error('Error en getPendingApproval:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener pedidos de una caja
 */
const getOrders = async (req, res) => {
  try {
    const { id } = req.params;
    const orders = await cashRegisterModel.getOrdersByCashRegister(id);
    res.json({ success: true, data: orders });
  } catch (error) {
    console.error('Error en getOrders:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener métodos de pago que se pueden asignar a una caja (sin MIXTO ni CREDITO)
 */
const getPaymentMethods = async (req, res) => {
  res.json({
    success: true,
    data: cashRegisterModel.OPENING_PAYMENT_METHODS
  });
};

module.exports = {
  getMyActiveRegister,
  checkOpenRegister,
  openRegister,
  getById,
  registerExpense,
  deleteExpense,
  closeRegister,
  approveRegister,
  observeRegister,
  addJustification,
  getAll,
  getMyHistory,
  getPendingApproval,
  getOrders,
  getPaymentMethods
};
