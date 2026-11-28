const express = require('express');
const router = express.Router();
const specialPriceController = require('../controllers/specialPriceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Consultas: requieren sesión de personal interno (no son públicas)
const internalStaff = [verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR')];

// Rutas de precios especiales (operaciones directas por ID)
router.get('/:id', ...internalStaff, specialPriceController.getById);
router.put('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.update);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), specialPriceController.remove);

// Ruta para obtener precio aplicable
router.get('/customer/:customer_id/product/:product_id', ...internalStaff, specialPriceController.getApplicablePrice);

module.exports = router;
