const express = require('express');
const router = express.Router();
const brandController = require('../controllers/brandController');
const authMiddleware = require('../middleware/authMiddleware');

router.get('/', brandController.list);
router.get('/:id', brandController.getById);
router.get('/:id/check-products', brandController.checkProducts);
router.post('/', authMiddleware, brandController.create);
router.put('/:id', authMiddleware, brandController.update);
router.delete('/:id', authMiddleware, brandController.remove);

// Rutas de gestion de estado
router.patch('/:id/activate', authMiddleware, brandController.activate);
router.patch('/:id/deactivate', authMiddleware, brandController.deactivate);
router.patch('/:id/toggle-status', authMiddleware, brandController.toggleStatus);

module.exports = router;
