const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const rolesPermissionsController = require('../controllers/rolesPermissionsController');

// Middleware para validar los roles permitidos
const verificarRolesPermitidos = (req, res, next) => {
  const rol = req.user?.role_id;
  if (![1, 2, 3].includes(rol)) {
    return res.status(403).json({ mensaje: 'Acceso denegado: Rol no autorizado' });
  }
  next();
};

// Aplicar middlewares a todas las rutas
router.use(verificarToken);
router.use(verificarRolesPermitidos);

// GET /api/roles-permissions/role/:roleId - Obtener permisos de un rol
router.get('/role/:roleId', rolesPermissionsController.getByRoleId);

// GET /api/roles-permissions/role/:roleId/grouped - Obtener permisos agrupados por módulo
router.get('/role/:roleId/grouped', rolesPermissionsController.getByRoleIdGrouped);

// GET /api/roles-permissions/:id - Obtener asignación por ID
router.get('/:id', rolesPermissionsController.getById);

// POST /api/roles-permissions - Asignar permiso a rol
router.post('/', rolesPermissionsController.assign);

// POST /api/roles-permissions/bulk - Asignar múltiples permisos
router.post('/bulk', rolesPermissionsController.assignBulk);

// PUT /api/roles-permissions/:id - Actualizar asignación
router.put('/:id', rolesPermissionsController.update);

// DELETE /api/roles-permissions/:id - Revocar permiso
router.delete('/:id', rolesPermissionsController.revoke);

// DELETE /api/roles-permissions/role/:roleId/permission/:permissionId - Revocar permiso específico
router.delete('/role/:roleId/permission/:permissionId', rolesPermissionsController.revokeByRoleAndPermission);

// DELETE /api/roles-permissions/role/:roleId/all - Revocar todos los permisos de un rol
router.delete('/role/:roleId/all', rolesPermissionsController.revokeAllByRole);

module.exports = router;
