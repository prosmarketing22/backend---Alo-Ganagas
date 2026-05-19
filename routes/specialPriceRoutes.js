const express = require('express');
const router = express.Router();
const specialPriceController = require('../controllers/specialPriceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Rutas de precios especiales (operaciones directas por ID)
router.get('/:id', specialPriceController.getById);
router.put('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.update);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), specialPriceController.remove);

// Ruta para obtener precio aplicable
router.get('/customer/:customer_id/product/:product_id', specialPriceController.getApplicablePrice);

module.exports = router;
