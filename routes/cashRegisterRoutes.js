const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const cashRegisterController = require('../controllers/cashRegisterController');
const authMiddleware = require('../middleware/authMiddleware');
const s3Service = require('../services/s3Service');

// Almacenamiento en memoria (se sube a S3)
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Solo se permiten imagenes (JPG, PNG, WEBP)'), false);
  }
};

const uploadExpenseVoucher = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }
}).single('voucher');

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// ====================================
// RUTAS PARA REPARTIDOR (su propia caja)
// ====================================

// Obtener caja activa del usuario actual
router.get('/my-register', cashRegisterController.getMyActiveRegister);

// Obtener historial de cajas del usuario actual
router.get('/my-history', cashRegisterController.getMyHistory);

// Verificar si tiene caja abierta
router.get('/check-open', cashRegisterController.checkOpenRegister);
router.get('/check-open/:userId', cashRegisterController.checkOpenRegister);

// Obtener metodos de pago disponibles
router.get('/payment-methods', cashRegisterController.getPaymentMethods);

// ====================================
// RUTAS PARA GERENTE/BASE
// ====================================

// Obtener todas las cajas (con filtros)
router.get('/', cashRegisterController.getAll);

// Obtener cajas pendientes de aprobacion
router.get('/pending-approval', cashRegisterController.getPendingApproval);

// Abrir caja (gerente/base abre para un repartidor, o repartidor abre su propia)
router.post('/open', cashRegisterController.openRegister);

// ====================================
// RUTAS CON ID DE CAJA
// ====================================

// Obtener caja por ID
router.get('/:id', cashRegisterController.getById);

// Obtener pedidos de una caja
router.get('/:id/orders', cashRegisterController.getOrders);

// Registrar gasto (con posible voucher)
router.post('/:id/expenses', (req, res, next) => {
  uploadExpenseVoucher(req, res, async (err) => {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ success: false, message: `Error de archivo: ${err.message}` });
    } else if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }

    // Si hay archivo, subir a S3 y agregar la ruta al body
    if (req.file) {
      try {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(req.file.originalname).toLowerCase();
        const filename = `expense-voucher-${uniqueSuffix}${ext}`;
        const key = `voucher_gastos/${filename}`;
        await s3Service.uploadFile(key, req.file.buffer, req.file.mimetype);
        req.body.voucher_path = `/uploads/${key}`;
      } catch (uploadError) {
        console.error('Error subiendo voucher a S3:', uploadError);
        return res.status(500).json({ success: false, message: 'Error al subir el voucher' });
      }
    }

    // Agregar cash_register_id al body desde params
    req.body.cash_register_id = req.params.id;

    next();
  });
}, cashRegisterController.registerExpense);

// Eliminar gasto
router.delete('/expenses/:expenseId', cashRegisterController.deleteExpense);

// Cerrar caja
router.post('/:id/close', cashRegisterController.closeRegister);

// Aprobar caja (gerente/base)
router.post('/:id/approve', cashRegisterController.approveRegister);

// Observar caja (gerente/base)
router.post('/:id/observe', cashRegisterController.observeRegister);

// Agregar justificacion (motorizado)
router.post('/:id/justify', cashRegisterController.addJustification);

module.exports = router;
