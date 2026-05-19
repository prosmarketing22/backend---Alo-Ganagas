const express = require('express');
const router = express.Router();
const multer = require('multer');
const paymentMethodConfigController = require('../controllers/paymentMethodConfigController');
const authMiddleware = require('../middleware/authMiddleware');

// Almacenamiento en memoria (se sube a S3 en el controller)
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Tipo de archivo no permitido. Solo se permiten imágenes (JPEG, PNG, WEBP)'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024
  }
});

// Todas las rutas requieren autenticación
router.use(authMiddleware);

// Rutas públicas para repartidores (obtener métodos activos)
router.get('/active', paymentMethodConfigController.getActivePaymentMethods);

// Rutas para gerente (configuración)
router.get('/', paymentMethodConfigController.getAllConfigs);
router.get('/:type', paymentMethodConfigController.getConfigByType);
router.patch('/:id/toggle', paymentMethodConfigController.toggleMethodActive);

// Rutas para billeteras móviles (Yape/Plin)
router.put('/mobile-wallet/:configId', paymentMethodConfigController.updateMobileWalletConfig);
router.post('/upload-qr/:configId', upload.single('qr_image'), paymentMethodConfigController.uploadQrImage);

// Rutas para cuentas bancarias
router.post('/bank-accounts/:configId', paymentMethodConfigController.createBankAccount);
router.put('/bank-accounts/:id', paymentMethodConfigController.updateBankAccount);
router.delete('/bank-accounts/:id', paymentMethodConfigController.deleteBankAccount);

module.exports = router;
