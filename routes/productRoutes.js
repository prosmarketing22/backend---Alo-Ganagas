const express = require('express');
const router = express.Router();
const productController = require('../controllers/productController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');
const uploadProduct = require('../config/multerProducts');

// Rutas públicas (sin autenticación)
router.get('/', productController.getAll);
router.get('/list', productController.list);
router.get('/stock-summary', productController.getStockSummary);
router.get('/low-stock', productController.getLowStock);
router.get('/stock/:warehouseId', productController.getStockByWarehouse);
router.get('/:id', productController.getById);

// Rutas protegidas con soporte para imagen
router.post('/', verificarToken, verificarRoles('GERENTE', 'BASE'), uploadProduct.single('image'), productController.create);
router.put('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), uploadProduct.single('image'), productController.update);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), productController.remove);

module.exports = router;
