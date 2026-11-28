const express = require('express');
const router = express.Router();
const inventoryController = require('../controllers/inventoryController');
const verificarToken = require('../middleware/authMiddleware');

router.get('/movements', verificarToken, inventoryController.getAll);
router.get('/movements/:id', verificarToken, inventoryController.getById);
router.post('/entry', verificarToken, inventoryController.createEntry);
router.post('/exit', verificarToken, inventoryController.createExit);
router.post('/adjustment', verificarToken, inventoryController.createAdjustment);
router.get('/product/:id', verificarToken, inventoryController.getByProduct);
router.get('/summary', verificarToken, inventoryController.getSummary);
router.get('/supplier/:supplierId/empty-balance', verificarToken, inventoryController.getSupplierEmptyBalance);

// Nuevos endpoints para transferencias
router.post('/transfer', verificarToken, inventoryController.createTransfer);
router.get('/transfers', verificarToken, inventoryController.getTransfers);

// Nuevo endpoint para preview de ajuste
router.post('/preview-adjustment', verificarToken, inventoryController.previewAdjustment);

// Endpoints para cuadre de inventario
router.get('/reconciliation/stock/:warehouseId', verificarToken, inventoryController.getStockForReconciliation);
router.post('/reconciliation', verificarToken, inventoryController.saveReconciliation);
router.get('/reconciliation/history', verificarToken, inventoryController.getReconciliationHistory);
router.get('/cylinder-control', verificarToken, inventoryController.getCylinderControl);

// Endpoints para stock de envases vacíos
router.get('/empty-stock', verificarToken, inventoryController.getEmptyContainerStock);
router.get('/empty-stock/:warehouseId', verificarToken, inventoryController.getEmptyContainerStock);
router.post('/empty-stock/adjust', verificarToken, inventoryController.adjustEmptyContainerStock);

module.exports = router;
