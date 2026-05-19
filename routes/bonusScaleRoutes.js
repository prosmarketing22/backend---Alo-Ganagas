const express = require('express');
const router = express.Router();
const bonusScaleController = require('../controllers/bonusScaleController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Rutas públicas
router.get('/', bonusScaleController.getAll);
router.get('/calculate', bonusScaleController.getBonusByPrice);
router.get('/:id', bonusScaleController.getById);

// Rutas protegidas
router.post('/', verificarToken, verificarRoles('GERENTE'), bonusScaleController.create);
router.put('/:id', verificarToken, verificarRoles('GERENTE'), bonusScaleController.update);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), bonusScaleController.remove);

module.exports = router;
