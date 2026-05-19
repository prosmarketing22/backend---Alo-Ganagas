const customerLoanModel = require('../models/customerLoanModel');

const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      debt_type: req.query.debt_type,
      customer_id: req.query.customer_id,
      container_type: req.query.container_type,
      status: req.query.status
    };

    const result = await customerLoanModel.getAll(filters);

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll customer loans:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los préstamos de clientes'
    });
  }
};

const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const loan = await customerLoanModel.getById(id);

    if (!loan) {
      return res.status(404).json({
        success: false,
        error: 'Préstamo no encontrado'
      });
    }

    res.json({
      success: true,
      data: loan
    });
  } catch (error) {
    console.error('Error en getById customer loan:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el préstamo'
    });
  }
};

const create = async (req, res) => {
  try {
    const {
      container_type,
      customer_id,
      warehouse_id,
      quantity,
      debt_type,
      loan_date,
      order_id,
      notes
    } = req.body;

    if (!container_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de envase es requerido'
      });
    }

    const validContainerTypes = ['BALON_GAS', 'BIDON_AGUA'];
    if (!validContainerTypes.includes(container_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de envase inválido. Valores permitidos: BALON_GAS, BIDON_AGUA'
      });
    }

    if (!warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'Debe seleccionar un almacén'
      });
    }

    if (!quantity || quantity <= 0) {
      return res.status(400).json({
        success: false,
        error: 'La cantidad debe ser mayor a 0'
      });
    }

    if (!debt_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de deuda es requerido'
      });
    }

    const validDebtTypes = ['NOS_DEBEN', 'DEBEMOS'];
    if (!validDebtTypes.includes(debt_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de deuda inválido. Valores permitidos: NOS_DEBEN, DEBEMOS'
      });
    }

    if (!customer_id) {
      return res.status(400).json({
        success: false,
        error: 'Debe especificar un cliente'
      });
    }

    const userId = req.user?.id || null;

    const loan = await customerLoanModel.create({
      container_type,
      customer_id,
      warehouse_id,
      quantity,
      debt_type,
      loan_date,
      order_id,
      notes
    }, userId);

    res.status(201).json({
      success: true,
      data: loan,
      message: 'Préstamo de cliente registrado exitosamente'
    });
  } catch (error) {
    console.error('Error en create customer loan:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al crear el préstamo'
    });
  }
};

const registerReturn = async (req, res) => {
  try {
    const { id } = req.params;
    const { quantity, returned_by, warehouse_id } = req.body;

    if (!quantity || quantity <= 0) {
      return res.status(400).json({
        success: false,
        error: 'La cantidad debe ser mayor a 0'
      });
    }

    const userId = req.user?.id || null;
    const returnedByUserId = returned_by || userId;
    const targetWarehouseId = warehouse_id || null;

    const loan = await customerLoanModel.registerReturn(id, quantity, userId, returnedByUserId, targetWarehouseId);

    res.json({
      success: true,
      data: loan,
      message: 'Devolución registrada exitosamente'
    });
  } catch (error) {
    console.error('Error en registerReturn customer loan:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al registrar la devolución'
    });
  }
};

const getSummary = async (req, res) => {
  try {
    const summary = await customerLoanModel.getSummary();

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    console.error('Error en getSummary customer loans:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el resumen de préstamos'
    });
  }
};

const getByCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const loans = await customerLoanModel.getByCustomer(id);

    res.json({
      success: true,
      data: loans
    });
  } catch (error) {
    console.error('Error en getByCustomer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los préstamos del cliente'
    });
  }
};

const getReturnsHistory = async (req, res) => {
  try {
    const { id } = req.params;
    const returns = await customerLoanModel.getReturnsHistory(id);

    res.json({
      success: true,
      data: returns
    });
  } catch (error) {
    console.error('Error en getReturnsHistory:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el historial de devoluciones'
    });
  }
};

const getGroupedByCustomer = async (req, res) => {
  try {
    const filters = {
      search: req.query.search,
      debt_type: req.query.debt_type
    };

    const result = await customerLoanModel.getGroupedByCustomer(filters);

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Error en getGroupedByCustomer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los préstamos agrupados'
    });
  }
};

module.exports = {
  getAll,
  getById,
  create,
  registerReturn,
  getSummary,
  getByCustomer,
  getReturnsHistory,
  getGroupedByCustomer
};
