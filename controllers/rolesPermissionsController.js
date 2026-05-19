const rolesPermissionsModel = require('../models/rolesPermissionsModel');
const rolesModel = require('../models/rolesModel');
const permissionsModel = require('../models/permissionsModel');

/**
 * GET /api/roles-permissions/role/:roleId
 * Obtener todos los permisos de un rol
 */
const getByRoleId = async (req, res) => {
  try {
    const { roleId } = req.params;

    // Verificar que el rol existe
    const role = await rolesModel.getById(roleId);
    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    const permissions = await rolesPermissionsModel.getByRoleId(roleId);

    res.json({
      success: true,
      data: {
        role,
        permissions
      }
    });
  } catch (error) {
    console.error('Error al obtener permisos del rol:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener permisos del rol'
    });
  }
};

/**
 * GET /api/roles-permissions/role/:roleId/grouped
 * Obtener permisos de un rol agrupados por módulo
 */
const getByRoleIdGrouped = async (req, res) => {
  try {
    const { roleId } = req.params;

    // Verificar que el rol existe
    const role = await rolesModel.getById(roleId);
    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    const permissionsGrouped = await rolesPermissionsModel.getByRoleIdGrouped(roleId);

    res.json({
      success: true,
      data: {
        role,
        permissions: permissionsGrouped
      }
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
 * GET /api/roles-permissions/:id
 * Obtener asignación por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const assignment = await rolesPermissionsModel.getById(id);

    if (!assignment) {
      return res.status(404).json({
        success: false,
        error: 'Asignación no encontrada'
      });
    }

    res.json({
      success: true,
      data: assignment
    });
  } catch (error) {
    console.error('Error al obtener asignación:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener asignación'
    });
  }
};

/**
 * POST /api/roles-permissions
 * Asignar un permiso a un rol
 */
const assign = async (req, res) => {
  try {
    const { role_id, permission_id, can_create, can_read, can_update, can_delete } = req.body;

    // Validaciones
    if (!role_id || !permission_id) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: role_id, permission_id'
      });
    }

    // Verificar que el rol existe
    const role = await rolesModel.getById(role_id);
    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    // Verificar que el permiso existe
    const permission = await permissionsModel.getById(permission_id);
    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permiso no encontrado'
      });
    }

    // Verificar si ya existe la asignación
    const existing = await rolesPermissionsModel.exists(role_id, permission_id);
    if (existing) {
      return res.status(409).json({
        success: false,
        error: 'El permiso ya está asignado a este rol'
      });
    }

    const assignment = await rolesPermissionsModel.assign(
      { role_id, permission_id, can_create, can_read, can_update, can_delete },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Permiso asignado exitosamente',
      data: assignment
    });
  } catch (error) {
    console.error('Error al asignar permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al asignar permiso'
    });
  }
};

/**
 * POST /api/roles-permissions/bulk
 * Asignar múltiples permisos a un rol
 */
const assignBulk = async (req, res) => {
  try {
    const { role_id, permissions } = req.body;

    // Validaciones
    if (!role_id || !permissions || !Array.isArray(permissions)) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: role_id, permissions (array)'
      });
    }

    // Verificar que el rol existe
    const role = await rolesModel.getById(role_id);
    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    const results = await rolesPermissionsModel.assignBulk(role_id, permissions, req.user?.id);

    res.status(201).json({
      success: true,
      message: `${results.length} permisos asignados/actualizados exitosamente`,
      data: results
    });
  } catch (error) {
    console.error('Error al asignar permisos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al asignar permisos'
    });
  }
};

/**
 * PUT /api/roles-permissions/:id
 * Actualizar permisos CRUD de una asignación
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { can_create, can_read, can_update, can_delete, status } = req.body;

    // Verificar que existe
    const existing = await rolesPermissionsModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Asignación no encontrada'
      });
    }

    const assignment = await rolesPermissionsModel.update(
      id,
      { can_create, can_read, can_update, can_delete, status },
      req.user?.id
    );

    res.json({
      success: true,
      message: 'Asignación actualizada exitosamente',
      data: assignment
    });
  } catch (error) {
    console.error('Error al actualizar asignación:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar asignación'
    });
  }
};

/**
 * DELETE /api/roles-permissions/:id
 * Revocar un permiso de un rol
 */
const revoke = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await rolesPermissionsModel.revoke(id, req.user?.id);

    if (!result) {
      return res.status(404).json({
        success: false,
        error: 'Asignación no encontrada'
      });
    }

    res.json({
      success: true,
      message: 'Permiso revocado exitosamente'
    });
  } catch (error) {
    console.error('Error al revocar permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al revocar permiso'
    });
  }
};

/**
 * DELETE /api/roles-permissions/role/:roleId/permission/:permissionId
 * Revocar permiso específico de un rol
 */
const revokeByRoleAndPermission = async (req, res) => {
  try {
    const { roleId, permissionId } = req.params;

    const result = await rolesPermissionsModel.revokeByRoleAndPermission(
      roleId,
      permissionId,
      req.user?.id
    );

    if (!result) {
      return res.status(404).json({
        success: false,
        error: 'Asignación no encontrada'
      });
    }

    res.json({
      success: true,
      message: 'Permiso revocado exitosamente'
    });
  } catch (error) {
    console.error('Error al revocar permiso:', error);
    res.status(500).json({
      success: false,
      error: 'Error al revocar permiso'
    });
  }
};

/**
 * DELETE /api/roles-permissions/role/:roleId/all
 * Revocar todos los permisos de un rol
 */
const revokeAllByRole = async (req, res) => {
  try {
    const { roleId } = req.params;

    // Verificar que el rol existe
    const role = await rolesModel.getById(roleId);
    if (!role) {
      return res.status(404).json({
        success: false,
        error: 'Rol no encontrado'
      });
    }

    const results = await rolesPermissionsModel.revokeAllByRole(roleId, req.user?.id);

    res.json({
      success: true,
      message: `${results.length} permisos revocados exitosamente`
    });
  } catch (error) {
    console.error('Error al revocar permisos:', error);
    res.status(500).json({
      success: false,
      error: 'Error al revocar permisos'
    });
  }
};

module.exports = {
  getByRoleId,
  getByRoleIdGrouped,
  getById,
  assign,
  assignBulk,
  update,
  revoke,
  revokeByRoleAndPermission,
  revokeAllByRole
};
