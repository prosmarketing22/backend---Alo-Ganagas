const express = require('express');
const multer = require('multer');
const router = express.Router();
const authMiddleware = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');
const controller = require('../controllers/collectionOperationController');

// Comprobantes de pago (Yape, Plin, transferencia, FISE): en memoria y luego a S3
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 6 },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype)) return cb(null, true);
    const error = new Error('El comprobante debe ser una imagen (JPG, PNG, WEBP) o PDF');
    error.status = 400;
    cb(error, false);
  }
});

router.use(authMiddleware);

// ---------- Repartidor: cobro y devolución unificados ----------
router.get('/customers', verificarRoles('REPARTIDOR'), controller.listCustomers);
router.get('/customers/:customerId', verificarRoles('REPARTIDOR'), controller.getCustomer);
router.get('/mine', verificarRoles('REPARTIDOR'), controller.listMine);
// Historial de Cobros: los repartidores consultan sus cobros y los de sus compañeros (solo lectura)
router.get('/history', verificarRoles('REPARTIDOR'), controller.listHistory);
router.get('/history/options', verificarRoles('REPARTIDOR'), controller.getHistoryOptions);
router.post('/', verificarRoles('REPARTIDOR'), upload.any(), controller.register);

// ---------- Gerencia y Base: reporte de cobros y devoluciones ----------
router.get('/report', verificarRoles('GERENTE', 'BASE'), controller.getReport);

// ---------- Gerencia y Base: créditos y cobros unificados ----------
router.get('/staff/customers', verificarRoles('GERENTE', 'BASE'), controller.staffListCustomers);
router.get('/staff/customers/:customerId', verificarRoles('GERENTE', 'BASE'), controller.staffGetCustomer);
router.get('/staff/customers/:customerId/history', verificarRoles('GERENTE', 'BASE'), controller.staffGetHistory);
router.get('/staff/operations', verificarRoles('GERENTE', 'BASE'), controller.staffListOperations);
router.post('/staff', verificarRoles('GERENTE', 'BASE'), upload.any(), controller.staffRegister);

module.exports = router;
