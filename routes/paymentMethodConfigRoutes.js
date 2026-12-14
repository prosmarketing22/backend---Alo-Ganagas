const express = require('express');
const router = express.Router();
const multer = require('multer');
const paymentMethodConfigController = require('../controllers/paymentMethodConfigController');
const authMiddleware = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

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

// Configuración: SOLO GERENTE. Los números de Yape/Plin, los QR y las cuentas
// bancarias se muestran al cliente para que pague: nadie más debe poder cambiarlos.
const soloGerente = verificarRol('GERENTE');
router.get('/', soloGerente, paymentMethodConfigController.getAllConfigs);
router.get('/:type', soloGerente, paymentMethodConfigController.getConfigByType);
router.patch('/:id/toggle', soloGerente, paymentMethodConfigController.toggleMethodActive);

// Rutas para billeteras móviles (Yape/Plin)
router.put('/mobile-wallet/:configId', soloGerente, paymentMethodConfigController.updateMobileWalletConfig);
router.post('/upload-qr/:configId', soloGerente, upload.single('qr_image'), paymentMethodConfigController.uploadQrImage);

// Rutas para cuentas bancarias
router.post('/bank-accounts/:configId', soloGerente, paymentMethodConfigController.createBankAccount);
router.put('/bank-accounts/:id', soloGerente, paymentMethodConfigController.updateBankAccount);
router.delete('/bank-accounts/:id', soloGerente, paymentMethodConfigController.deleteBankAccount);

module.exports = router;
