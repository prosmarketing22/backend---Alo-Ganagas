const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const usersController = require('../controllers/usersController');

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

// GET /api/users - Obtener todos los usuarios
router.get('/', usersController.getAll);

// GET /api/users/:id - Obtener usuario por ID
router.get('/:id', usersController.getById);

// POST /api/users - Crear nuevo usuario
router.post('/', usersController.create);

// PUT /api/users/:id - Actualizar usuario
router.put('/:id', usersController.update);

// DELETE /api/users/:id - Eliminar usuario (soft delete)
router.delete('/:id', usersController.remove);

// POST /api/users/:id/unlock - Desbloquear cuenta
router.post('/:id/unlock', usersController.unlockAccount);

module.exports = router;
