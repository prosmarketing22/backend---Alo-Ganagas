const express = require('express');
const router = express.Router();
const productController = require('../controllers/productController');
const productStatusController = require('../controllers/productStatusController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');
const uploadProduct = require('../config/multerProducts');
const { notifyOnSuccess } = require('../services/productCatalogNotifier');

// Rutas públicas (sin autenticación)
router.get('/', productController.getAll);
router.get('/list', productController.list);
router.get('/stock-summary', productController.getStockSummary);
router.get('/low-stock', productController.getLowStock);
router.get('/stock/:warehouseId', productController.getStockByWarehouse);
router.get('/:id', productController.getById);

// Administración del catálogo: solo GERENTE (registrar, editar, activar/desactivar, eliminar).
// Base / Recepción consulta el catálogo en solo lectura con las rutas GET de arriba.
// notifyOnSuccess avisa por socket a Gerencia y Base para que vean el catálogo actualizado al instante.
router.post('/', verificarToken, verificarRoles('GERENTE'), notifyOnSuccess('created'), uploadProduct.single('image'), productController.create);
router.put('/:id', verificarToken, verificarRoles('GERENTE'), notifyOnSuccess('updated'), uploadProduct.single('image'), productController.update);
router.patch('/:id/status', verificarToken, verificarRoles('GERENTE'), notifyOnSuccess('status'), productStatusController.setStatus);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), notifyOnSuccess('deleted'), productController.remove);

module.exports = router;
