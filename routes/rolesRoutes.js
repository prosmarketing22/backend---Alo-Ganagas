const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const rolesController = require('../controllers/rolesController');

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

// GET /api/roles/list - Obtener roles activos (para selects)
router.get('/list', rolesController.getAllSimple);

// GET /api/roles - Obtener todos los roles con paginación
router.get('/', rolesController.getAll);

// GET /api/roles/:id - Obtener rol por ID
router.get('/:id', rolesController.getById);

// POST /api/roles - Crear nuevo rol
router.post('/', rolesController.create);

// PUT /api/roles/:id - Actualizar rol
router.put('/:id', rolesController.update);

// DELETE /api/roles/:id - Eliminar rol (soft delete)
router.delete('/:id', rolesController.remove);

module.exports = router;
