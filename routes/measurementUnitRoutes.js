const express = require('express');
const router = express.Router();
const measurementUnitController = require('../controllers/measurementUnitController');
const authMiddleware = require('../middleware/authMiddleware');

// Rutas publicas
router.get('/', measurementUnitController.getAll);
router.get('/list', measurementUnitController.list);
router.get('/:id', measurementUnitController.getById);
router.get('/:id/check-products', measurementUnitController.checkProducts);

// Rutas protegidas
router.post('/', authMiddleware, measurementUnitController.create);
router.put('/:id', authMiddleware, measurementUnitController.update);
router.delete('/:id', authMiddleware, measurementUnitController.remove);
router.patch('/:id/toggle-active', authMiddleware, measurementUnitController.toggleActive);

module.exports = router;
