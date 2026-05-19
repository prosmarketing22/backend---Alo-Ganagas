const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const permissionsController = require('../controllers/permissionsController');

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

// GET /api/permissions/list - Obtener permisos activos (para selects)
router.get('/list', permissionsController.getAllSimple);

// GET /api/permissions/grouped - Obtener permisos agrupados por módulo
router.get('/grouped', permissionsController.getAllGroupedByModule);

// GET /api/permissions/modules - Obtener lista de módulos
router.get('/modules', permissionsController.getModules);

// GET /api/permissions - Obtener todos los permisos con paginación
router.get('/', permissionsController.getAll);

// GET /api/permissions/:id - Obtener permiso por ID
router.get('/:id', permissionsController.getById);

// POST /api/permissions - Crear nuevo permiso
router.post('/', permissionsController.create);

// PUT /api/permissions/:id - Actualizar permiso
router.put('/:id', permissionsController.update);

// DELETE /api/permissions/:id - Eliminar permiso (soft delete)
router.delete('/:id', permissionsController.remove);

module.exports = router;
