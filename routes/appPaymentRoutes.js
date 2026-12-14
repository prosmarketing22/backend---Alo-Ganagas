const express = require('express');
const multer = require('multer');
const router = express.Router();
const appPaymentController = require('../controllers/appPaymentController');
const authMiddleware = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

// Comprobante del cliente en memoria (se sube a S3 en el controller).
// Imágenes o PDF; algunos Android envían el mimetype vacío o genérico.
const uploadVoucher = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ok = mime.startsWith('image/') || mime === 'application/pdf' || mime === '' || mime === 'application/octet-stream';
    if (ok) cb(null, true);
    else cb(Object.assign(new Error('El comprobante debe ser una imagen o un PDF.'), { status: 400 }), false);
  }
}).single('voucher');

router.use(authMiddleware);

// ---------- Cliente (App) ----------
router.get('/client/options', verificarRol('CLIENTE'), appPaymentController.clientOptions);
router.get('/client/orders/:orderId', verificarRol('CLIENTE'), appPaymentController.clientOrderPayment);
router.post('/client/orders/:orderId/start', verificarRol('CLIENTE'), appPaymentController.clientStart);
router.post('/client/orders/:orderId/pay', verificarRol('CLIENTE'), uploadVoucher, appPaymentController.clientPay);
router.post('/client/payments/:id/submit', verificarRol('CLIENTE'), uploadVoucher, appPaymentController.clientSubmit);
router.post('/client/payments/:id/cancel', verificarRol('CLIENTE'), appPaymentController.clientCancel);

// ---------- Gerencia ----------
router.get('/settings', verificarRol('GERENTE'), appPaymentController.getSettings);
router.put('/settings', verificarRol('GERENTE'), appPaymentController.updateSettings);
router.patch('/methods/:configId', verificarRol('GERENTE'), appPaymentController.updateMethod);
router.get('/stats', verificarRol('GERENTE'), appPaymentController.stats);
router.get('/pending-count', verificarRol('GERENTE'), appPaymentController.pendingCount);
router.get('/', verificarRol('GERENTE'), appPaymentController.list);
router.get('/:id', verificarRol('GERENTE'), appPaymentController.getById);
router.post('/:id/confirm', verificarRol('GERENTE'), appPaymentController.confirm);
router.post('/:id/observe', verificarRol('GERENTE'), appPaymentController.observe);
router.post('/:id/annul', verificarRol('GERENTE'), appPaymentController.annul);

module.exports = router;
