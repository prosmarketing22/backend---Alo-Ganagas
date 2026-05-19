const express = require('express');
const router = express.Router();
const expenseCategoryController = require('../controllers/expenseCategoryController');
const authMiddleware = require('../middleware/authMiddleware');

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Obtener todas las categorias
router.get('/', expenseCategoryController.getAll);

// Reordenar categorias
router.put('/reorder', expenseCategoryController.reorder);

// Obtener categoria por ID
router.get('/:id', expenseCategoryController.getById);

// Crear categoria
router.post('/', expenseCategoryController.create);

// Actualizar categoria
router.put('/:id', expenseCategoryController.update);

// Eliminar categoria
router.delete('/:id', expenseCategoryController.remove);

module.exports = router;
