const express = require('express');
const multer = require('multer');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const purchaseController = require('../controllers/purchaseController');
const { voucherFileFilter, MAX_VOUCHER_BYTES, MAX_VOUCHER_FILES } = require('../utils/purchaseVouchers');

// Comprobantes de pago al proveedor (Yape, Plin, transferencia, depósito…): en memoria y luego a S3.
// Solo actúa en peticiones multipart; las peticiones JSON (pago sin comprobante) pasan igual.
const uploadVouchers = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_VOUCHER_BYTES, files: MAX_VOUCHER_FILES },
  fileFilter: voucherFileFilter
}).any();

// Compras a proveedores y cuentas por pagar: solo el GERENTE
router.use(verificarToken, verificarRol(['GERENTE']));

// Rutas fijas antes de /:id
router.get('/stats', purchaseController.getStats);
router.get('/payables', purchaseController.getPayables);
router.get('/payments', purchaseController.getPayments);
router.post('/supplier-payments', uploadVouchers, purchaseController.paySupplier);
router.post('/payments/:paymentId/annul', purchaseController.annulPayment);
router.post('/payments/:paymentId/voucher', uploadVouchers, purchaseController.attachPaymentVoucher);

router.get('/', purchaseController.getAll);
router.post('/', uploadVouchers, purchaseController.create);
router.get('/:id', purchaseController.getById);
router.patch('/:id', purchaseController.update);
router.post('/:id/annul', purchaseController.annul);
router.post('/:id/payments', uploadVouchers, purchaseController.addPayment);

module.exports = router;
