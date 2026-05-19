const express = require('express');
const router = express.Router();
const multer = require('multer');
const portalController = require('../controllers/portalController');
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

const uploadVoucher = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024
  }
});

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Resumen de cuenta
router.get('/summary', portalController.getSummary);

// Métodos de pago activos (para clientes)
router.get('/payment-methods', paymentMethodConfigController.getActivePaymentMethods);

// Productos disponibles
router.get('/products', portalController.getAvailableProducts);

// Pedidos
router.get('/my-orders', portalController.getMyOrders);
router.get('/my-orders/:id', portalController.getOrderDetail);
router.post('/orders', uploadVoucher.single('voucher'), portalController.createOrder);

// Envases prestados
router.get('/my-loans', portalController.getMyLoans);

// GANAGAS
router.get('/my-ganagas', portalController.getMyGanagas);
router.get('/ways-to-earn', portalController.getWaysToEarn);

// Referidos
router.get('/my-referrals', portalController.getMyReferrals);
router.get('/referral-code', portalController.getReferralCode);

// Perfil
router.put('/profile', portalController.updateProfile);

// Mantenimiento
router.post('/request-maintenance', portalController.requestMaintenance);

// OSINERGMIN - Documentos públicos para clientes
router.get('/osinergmin', portalController.getOsinergminDocuments);
router.get('/osinergmin/:id/preview', portalController.previewDocument);
router.get('/osinergmin/:id/download', portalController.downloadDocument);

module.exports = router;
