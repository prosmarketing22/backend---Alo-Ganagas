const express = require('express');
const router = express.Router();
const productWarehouseStockController = require('../controllers/productWarehouseStockController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Rutas públicas (consulta de stock)
router.get('/', productWarehouseStockController.getAll);
router.get('/warehouse/:warehouseId', productWarehouseStockController.getByWarehouse);
router.get('/product/:productId', productWarehouseStockController.getByProduct);
router.get('/product/:productId/warehouse/:warehouseId', productWarehouseStockController.getOne);

// Rutas protegidas (actualización de stock)
router.put(
  '/product/:productId/warehouse/:warehouseId',
  verificarToken,
  verificarRoles('GERENTE', 'BASE'),
  productWarehouseStockController.update
);

module.exports = router;
