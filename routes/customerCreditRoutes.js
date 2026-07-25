const express = require('express');
const router = express.Router();
const multer = require('multer');
const customerCreditController = require('../controllers/customerCreditController');
const authMiddleware = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Configuración de multer para vouchers de crédito
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB (el cliente recomprime imágenes)
  fileFilter: (req, file, cb) => {
    // Aceptar imágenes, PDF y también mimetypes vacíos/genéricos que algunos
    // dispositivos Android envían desde cámara/selector de archivos.
    const mt = (file.mimetype || '').toLowerCase();
    const allowed =
      mt.startsWith('image/') ||
      mt === 'application/pdf' ||
      mt === '' ||
      mt === 'application/octet-stream';
    if (allowed) {
      cb(null, true);
    } else {
      cb(new Error('Tipo de archivo no permitido. Use una imagen o PDF.'));
    }
  }
});

// Todas las rutas requieren autenticación
router.use(authMiddleware);

// ============================================
// RUTAS DE CONSULTA (GERENTE, BASE)
// ============================================

// Resumen de créditos para dashboard
router.get('/summary', verificarRoles('GERENTE', 'BASE'), customerCreditController.getSummary);

// Clientes con deuda pendiente (también accesible por REPARTIDOR)
router.get('/customers-with-debt', verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), customerCreditController.getCustomersWithDebt);

// Historial de crédito de un cliente
router.get('/customer/:customerId', verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), customerCreditController.getByCustomer);

// Validar límite de crédito de un cliente
router.get('/validate-limit/:customerId', verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), customerCreditController.validateCreditLimit);

// Asignaciones de cobro de un cliente
router.get('/assignments/customer/:customerId', verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), customerCreditController.getAssignmentsByCustomer);

// ============================================
// RUTAS DE REPARTIDOR
// ============================================

// Obtener mis asignaciones de cobro
router.get('/my-assignments', verificarRoles('REPARTIDOR'), customerCreditController.getMyAssignments);

// Autoasignar cobro de un cliente
router.post('/assign/:customerId', verificarRoles('REPARTIDOR'), customerCreditController.assignToMe);

// Completar asignación de cobro (con posibles vouchers por método de pago)
router.post('/complete/:id', verificarRoles('REPARTIDOR'), upload.any(), customerCreditController.completeAssignment);

// Cancelar asignación de cobro
router.delete('/assignment/:id', verificarRoles('REPARTIDOR'), customerCreditController.cancelAssignment);

// ============================================
// RUTAS DE OPERACIONES (GERENTE, BASE)
// ============================================

// Registrar pago/abono de deuda (con posible voucher)
router.post('/payment', verificarRoles('GERENTE', 'BASE', 'REPARTIDOR'), upload.single('voucher'), customerCreditController.registerPayment);

// Registrar ajuste manual (GERENTE, BASE)
router.post('/adjustment', verificarRoles('GERENTE', 'BASE'), customerCreditController.registerAdjustment);

// Registrar cobro asignándolo a un repartidor (BASE)
router.post('/collection-for-deliverer', verificarRoles('BASE'), upload.single('voucher'), customerCreditController.registerCollectionForDeliverer);

// ============================================
// RUTAS GENÉRICAS (al final para evitar conflictos)
// ============================================

// Listar todas las transacciones de crédito
router.get('/', verificarRoles('GERENTE', 'BASE'), customerCreditController.getAll);

// Obtener transacción por ID
router.get('/:id', verificarRoles('GERENTE', 'BASE'), customerCreditController.getById);

module.exports = router;
