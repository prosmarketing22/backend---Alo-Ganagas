const permissionsModel = require('../models/permissionsModel');

/**
 * GET /api/permissions
 * Obtener todos los permisos con paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, status, module, search } = req.query;
    const result = await permissionsModel.getAll({ page, limit, status, module, search });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener permisos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener permisos'
    });
  }
};

/**
 * GET /api/permissions/list
 * Obtener todos los permisos activos (para selects)
 */
const getAllSimple = async (req, res) => {
  try {
    const permissions = await permissionsModel.getAllSimple();

    res.json({
      success: true,
      data: permissions
    });
  } catch (error) {
    console.error('Error al obtener permisos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener permisos'
    });
  }
};

/**
 * GET /api/permissions/grouped
 * Obtener permisos agrupados por módulo
 */
const getAllGroupedByModule = async (req, res) => {
  try {
    const grouped = await permissionsModel.getAllGroupedByModule();

    res.json({
      success: true,
      data: grouped
    });
  } catch (error) {
    console.error('Error al obtener permisos agrupados:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener permisos agrupados'
    });
  }
};

/**
 * GET /api/permissions/modules
 * Obtener lista de módulos únicos
 */
const getModules = async (req, res) => {
  try {
    const modules = await permissionsModel.getModules();

    res.json({
      success: true,
      data: modules
    });
  } catch (error) {
    console.error('Error al obtener módulos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener módulos'
    });
  }
};

/**
 * GET /api/permissions/:id
 * Obtener permiso por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const permission = await permissionsModel.getById(id);

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permiso no encontrado'
      });
    }

    res.json({
      success: true,
      data: permission
    });
  } catch (error) {
    console.error('Error al obtener permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener permiso'
    });
  }
};

/**
 * POST /api/permissions
 * Crear nuevo permiso
 */
const create = async (req, res) => {
  try {
    const { module, name, code, description, status } = req.body;

    // Validaciones
    if (!module || !name || !code) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: module, name, code'
      });
    }

    // Verificar código único
    const existingPermission = await permissionsModel.getByCode(code);
    if (existingPermission) {
      return res.status(409).json({
        success: false,
        error: 'El código de permiso ya existe'
      });
    }

    const permission = await permissionsModel.create(
      { module, name, code, description, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Permiso creado exitosamente',
      data: permission
    });
  } catch (error) {
    console.error('Error al crear permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear permiso'
    });
  }
};

/**
 * PUT /api/permissions/:id
 * Actualizar permiso
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { module, name, code, description, status } = req.body;

    // Verificar que el permiso existe
    const existingPermission = await permissionsModel.getById(id);
    if (!existingPermission) {
      return res.status(404).json({
        success: false,
        error: 'Permiso no encontrado'
      });
    }

    // Si se cambia el código, verificar que no exista
    if (code && code !== existingPermission.code) {
      const codeExists = await permissionsModel.getByCode(code);
      if (codeExists) {
        return res.status(409).json({
          success: false,
          error: 'El código de permiso ya existe'
        });
      }
    }

    const permission = await permissionsModel.update(
      id,
      { module, name, code, description, status },
      req.user?.id
    );

    res.json({
      success: true,
      message: 'Permiso actualizado exitosamente',
      data: permission
    });
  } catch (error) {
    console.error('Error al actualizar permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar permiso'
    });
  }
};

/**
 * DELETE /api/permissions/:id
 * Eliminar permiso (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    // Verificar si está asignado a roles
    const isAssigned = await permissionsModel.isAssignedToRoles(id);
    if (isAssigned) {
      return res.status(400).json({
        success: false,
        error: 'No se puede eliminar el permiso porque está asignado a roles'
      });
    }

    const permission = await permissionsModel.remove(id, req.user?.id);

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permiso no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Permiso eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar permiso'
    });
  }
};

module.exports = {
  getAll,
  getAllSimple,
  getAllGroupedByModule,
  getModules,
  getById,
  create,
  update,
  remove
};
