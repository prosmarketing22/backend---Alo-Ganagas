const supplierLoanModel = require('../models/supplierLoanModel');

const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      debt_type: req.query.debt_type,
      supplier_id: req.query.supplier_id,
      container_type: req.query.container_type,
      status: req.query.status
    };

    const result = await supplierLoanModel.getAll(filters);

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll supplier loans:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los préstamos de proveedores'
    });
  }
};

const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const loan = await supplierLoanModel.getById(id);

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
    console.error('Error en getById supplier loan:', error);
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
      supplier_id,
      quantity,
      debt_type,
      loan_date,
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

    if (!supplier_id) {
      return res.status(400).json({
        success: false,
        error: 'Debe especificar un proveedor'
      });
    }

    const userId = req.user?.id || null;

    const loan = await supplierLoanModel.create({
      container_type,
      supplier_id,
      quantity,
      debt_type,
      loan_date,
      notes
    }, userId);

    res.status(201).json({
      success: true,
      data: loan,
      message: 'Préstamo de proveedor registrado exitosamente'
    });
  } catch (error) {
    console.error('Error en create supplier loan:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al crear el préstamo'
    });
  }
};

const registerReturn = async (req, res) => {
  try {
    const { id } = req.params;
    const { quantity, warehouse_id } = req.body;

    if (!quantity || quantity <= 0) {
      return res.status(400).json({
        success: false,
        error: 'La cantidad debe ser mayor a 0'
      });
    }

    const userId = req.user?.id || null;

    const loan = await supplierLoanModel.registerReturn(id, quantity, userId, warehouse_id || null);

    res.json({
      success: true,
      data: loan,
      message: 'Devolución registrada exitosamente'
    });
  } catch (error) {
    console.error('Error en registerReturn supplier loan:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al registrar la devolución'
    });
  }
};

const getSummary = async (req, res) => {
  try {
    const summary = await supplierLoanModel.getSummary();

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    console.error('Error en getSummary supplier loans:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el resumen de préstamos'
    });
  }
};

const getBySupplier = async (req, res) => {
  try {
    const { id } = req.params;
    const loans = await supplierLoanModel.getBySupplier(id);

    res.json({
      success: true,
      data: loans
    });
  } catch (error) {
    console.error('Error en getBySupplier:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los préstamos del proveedor'
    });
  }
};

const getGroupedBySupplier = async (req, res) => {
  try {
    const filters = {
      search: req.query.search,
      debt_type: req.query.debt_type
    };

    const result = await supplierLoanModel.getGroupedBySupplier(filters);

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Error en getGroupedBySupplier:', error);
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
  getBySupplier,
  getGroupedBySupplier
};
