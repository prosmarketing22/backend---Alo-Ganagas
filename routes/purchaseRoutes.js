const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const purchaseController = require('../controllers/purchaseController');

// Compras a proveedores y cuentas por pagar: solo el GERENTE
router.use(verificarToken, verificarRol(['GERENTE']));

// Rutas fijas antes de /:id
router.get('/stats', purchaseController.getStats);
router.get('/payables', purchaseController.getPayables);
router.get('/payments', purchaseController.getPayments);
router.post('/supplier-payments', purchaseController.paySupplier);
router.post('/payments/:paymentId/annul', purchaseController.annulPayment);

router.get('/', purchaseController.getAll);
router.post('/', purchaseController.create);
router.get('/:id', purchaseController.getById);
router.patch('/:id', purchaseController.update);
router.post('/:id/annul', purchaseController.annul);
router.post('/:id/payments', purchaseController.addPayment);

module.exports = router;
