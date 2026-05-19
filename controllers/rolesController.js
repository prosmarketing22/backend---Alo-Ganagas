const rolesModel = require('../models/rolesModel');

/**
 * GET /api/roles
 * Obtener todos los roles con paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, status, search } = req.query;
    const result = await rolesModel.getAll({ page, limit, status, search });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener roles:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener roles'
    });
  }
};

/**
 * GET /api/roles/list
 * Obtener todos los roles activos (para selects)
 */
const getAllSimple = async (req, res) => {
  try {
    const roles = await rolesModel.getAllSimple();

    res.json({
      success: true,
      data: roles
    });
  } catch (error) {
    console.error('Error al obtener roles:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener roles'
    });
  }
};

/**
 * GET /api/roles/:id
 * Obtener rol por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const role = await rolesModel.getById(id);

    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    res.json({
      success: true,
      data: role
    });
  } catch (error) {
    console.error('Error al obtener rol:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener rol'
    });
  }
};

/**
 * POST /api/roles
 * Crear nuevo rol
 */
const create = async (req, res) => {
  try {
    const { name, code, description, status } = req.body;

    // Validaciones
    if (!name || !code) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: name, code'
      });
    }

    // Verificar código único
    const existingRole = await rolesModel.getByCode(code);
    if (existingRole) {
      return res.status(409).json({
        success: false,
        error: 'El código de rol ya existe'
      });
    }

    const role = await rolesModel.create(
      { name, code, description, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Rol creado exitosamente',
      data: role
    });
  } catch (error) {
    console.error('Error al crear rol:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear rol'
    });
  }
};

/**
 * PUT /api/roles/:id
 * Actualizar rol
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, code, description, status } = req.body;

    // Verificar que el rol existe
    const existingRole = await rolesModel.getById(id);
    if (!existingRole) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    // Si se cambia el código, verificar que no exista
    if (code && code.toUpperCase() !== existingRole.code) {
      const codeExists = await rolesModel.getByCode(code);
      if (codeExists) {
        return res.status(409).json({
          success: false,
          error: 'El código de rol ya existe'
        });
      }
    }

    const role = await rolesModel.update(id, { name, code, description, status }, req.user?.id);

    res.json({
      success: true,
      message: 'Rol actualizado exitosamente',
      data: role
    });
  } catch (error) {
    console.error('Error al actualizar rol:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar rol'
    });
  }
};

/**
 * DELETE /api/roles/:id
 * Eliminar rol (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    // Verificar si tiene usuarios asignados
    const hasUsers = await rolesModel.hasUsers(id);
    if (hasUsers) {
      return res.status(400).json({
        success: false,
        error: 'No se puede eliminar el rol porque tiene usuarios asignados'
      });
    }

    const role = await rolesModel.remove(id, req.user?.id);

    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Rol eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar rol:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar rol'
    });
  }
};

module.exports = {
  getAll,
  getAllSimple,
  getById,
  create,
  update,
  remove
};
