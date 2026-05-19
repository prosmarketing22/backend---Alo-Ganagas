const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const warehouseController = require('../controllers/warehouseController');

// Rutas específicas primero (antes de /:id)
router.get('/main', warehouseController.getMain);

// Obtener disponibilidad de stock por almacén para una lista de productos
router.post('/stock-availability', verificarToken, warehouseController.getStockAvailability);

// Obtener almacenes con stock disponible para un producto específico
router.get('/product/:productId/availability', verificarToken, warehouseController.getWarehousesForProduct);

router.get('/', warehouseController.list);

// Rutas con parámetros dinámicos al final
router.get('/:id', warehouseController.getById);

// Obtener stock de productos en un almacén específico
router.get('/:id/products', verificarToken, warehouseController.getWarehouseProducts);

router.post('/', verificarToken, warehouseController.create);

router.put('/:id', verificarToken, warehouseController.update);

router.put('/:id/set-main', verificarToken, warehouseController.setAsMain);

router.delete('/:id', verificarToken, warehouseController.remove);

module.exports = router;
