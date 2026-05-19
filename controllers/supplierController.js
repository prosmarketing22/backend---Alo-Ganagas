const supplierModel = require('../models/supplierModel');

/**
 * Validar formato de RUC (11 dígitos numéricos)
 */
const isValidRuc = (ruc) => {
  if (!ruc) return true;
  return /^\d{11}$/.test(ruc);
};

/**
 * GET /api/suppliers
 * Obtener todos los proveedores con paginación y filtros
 */
const list = async (req, res) => {
  try {
    const { page, limit, status, search } = req.query;
    const result = await supplierModel.getAll({ page, limit, status, search });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener proveedores:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener proveedores'
    });
  }
};

/**
 * GET /api/suppliers/:id
 * Obtener proveedor por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const supplier = await supplierModel.getById(id);

    if (!supplier) {
      return res.status(404).json({
        success: false,
        error: 'Proveedor no encontrado'
      });
    }

    res.json({
      success: true,
      data: supplier
    });
  } catch (error) {
    console.error('Error al obtener proveedor:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener proveedor'
    });
  }
};

/**
 * GET /api/suppliers/ruc/:ruc
 * Buscar proveedor por RUC
 */
const getByRuc = async (req, res) => {
  try {
    const { ruc } = req.params;

    if (!isValidRuc(ruc)) {
      return res.status(400).json({
        success: false,
        error: 'El RUC debe contener exactamente 11 dígitos numéricos'
      });
    }

    const supplier = await supplierModel.getByRuc(ruc);

    if (!supplier) {
      return res.status(404).json({
        success: false,
        error: 'Proveedor no encontrado'
      });
    }

    res.json({
      success: true,
      data: supplier
    });
  } catch (error) {
    console.error('Error al buscar proveedor por RUC:', error);
    res.status(500).json({
      success: false,
      error: 'Error al buscar proveedor por RUC'
    });
  }
};

/**
 * POST /api/suppliers
 * Crear nuevo proveedor
 */
const create = async (req, res) => {
  try {
    const { ruc, business_name, trade_name, address, phone, email, contact_person, status } = req.body;

    if (!business_name) {
      return res.status(400).json({
        success: false,
        error: 'El campo business_name es requerido'
      });
    }

    if (ruc && !isValidRuc(ruc)) {
      return res.status(400).json({
        success: false,
        error: 'El RUC debe contener exactamente 11 dígitos numéricos'
      });
    }

    if (ruc) {
      const existingSupplier = await supplierModel.getByRuc(ruc);
      if (existingSupplier) {
        return res.status(409).json({
          success: false,
          error: 'Ya existe un proveedor con este RUC'
        });
      }
    }

    const supplier = await supplierModel.create(
      { ruc, business_name, trade_name, address, phone, email, contact_person, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Proveedor creado exitosamente',
      data: supplier
    });
  } catch (error) {
    console.error('Error al crear proveedor:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear proveedor'
    });
  }
};

/**
 * PUT /api/suppliers/:id
 * Actualizar proveedor
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { ruc, business_name, trade_name, address, phone, email, contact_person, status } = req.body;

    const existingSupplier = await supplierModel.getById(id);
    if (!existingSupplier) {
      return res.status(404).json({
        success: false,
        error: 'Proveedor no encontrado'
      });
    }

    if (ruc && !isValidRuc(ruc)) {
      return res.status(400).json({
        success: false,
        error: 'El RUC debe contener exactamente 11 dígitos numéricos'
      });
    }

    if (ruc && ruc !== existingSupplier.ruc) {
      const rucExists = await supplierModel.getByRuc(ruc);
      if (rucExists) {
        return res.status(409).json({
          success: false,
          error: 'Ya existe un proveedor con este RUC'
        });
      }
    }

    const supplier = await supplierModel.update(
      id,
      { ruc, business_name, trade_name, address, phone, email, contact_person, status },
      req.user?.id
    );

    res.json({
      success: true,
      message: 'Proveedor actualizado exitosamente',
      data: supplier
    });
  } catch (error) {
    console.error('Error al actualizar proveedor:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar proveedor'
    });
  }
};

/**
 * DELETE /api/suppliers/:id
 * Eliminar proveedor (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const supplier = await supplierModel.remove(id, req.user?.id);

    if (!supplier) {
      return res.status(404).json({
        success: false,
        error: 'Proveedor no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Proveedor eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar proveedor:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar proveedor'
    });
  }
};

module.exports = {
  list,
  getById,
  getByRuc,
  create,
  update,
  remove
};
