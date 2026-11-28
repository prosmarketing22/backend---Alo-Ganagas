const express = require('express');
const router = express.Router();
const multer = require('multer');
const orderController = require('../controllers/orderController');
const paymentMethodConfigModel = require('../models/paymentMethodConfigModel');
const authMiddleware = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');

// Almacenamiento en memoria (se sube a S3 en el controller)
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  // Aceptar imágenes, PDF y mimetypes vacíos/genéricos que algunos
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
    cb(new Error('Tipo de archivo no permitido. Use una imagen o PDF.'), false);
  }
};

const uploadDeliveryVouchers = multer({
  storage,
  fileFilter,
  limits: { fileSize: 25 * 1024 * 1024 } // 25MB (el cliente recomprime imágenes)
}).fields([
  { name: 'delivery_vouchers', maxCount: 10 },
  { name: 'debt_vouchers', maxCount: 10 }
]);

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Endpoint para obtener metodos de pago activos (para repartidores)
router.get('/payment-methods', async (req, res) => {
  try {
    const configuredMethods = await paymentMethodConfigModel.getActivePaymentMethods();

    const methods = [
      { method_type: 'EFECTIVO', display_order: 0 }
    ];

    configuredMethods.forEach(m => {
      if (m.method_type !== 'EFECTIVO' && m.method_type !== 'CREDITO') {
        methods.push(m);
      }
    });

    methods.push({ method_type: 'CREDITO', display_order: 90 });

    res.json({ success: true, data: methods });
  } catch (error) {
    console.error('Error obteniendo metodos de pago:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// Rutas especiales (deben ir antes de :id)
router.get('/summary', orderController.getSummary);
router.get('/status-counts', orderController.getStatusCounts);
router.get('/dispatch-counts', orderController.getDispatchCounts);
// Calendario de pedidos programados (vista del gerente)
router.get('/calendar', verificarRol(['GERENTE', 'BASE']), orderController.getCalendar);
router.get('/pending', orderController.getPending);
router.get('/pending/count', orderController.getPendingCount);
router.get('/deliverers', orderController.getDeliverers);
router.get('/my-orders', orderController.getMyOrders);
router.get('/my-orders-preregistration', orderController.getMyOrdersWithPreregistration);
router.get('/my-exchanges', orderController.getMyCylinderExchanges);
router.get('/my-exchanges/summary', orderController.getMyCylinderExchangeSummary);
router.get('/available', orderController.getAvailableForSelfAssign);
router.get('/deliverer/:id', orderController.getByDeliverer);
router.get('/customer/:id', orderController.getByCustomer);

// Rutas para pre-registro de pagos/intercambios por gerente/base
router.get('/for-preregistration', orderController.getOrdersForPreregistration);

// Exportar a Excel (debe ir antes de /:id)
router.get('/export', orderController.exportToExcel);

// CRUD basico
router.get('/', orderController.getAll);
router.get('/:id', orderController.getById);
router.post('/', orderController.create);

// Acciones de flujo de estados
router.put('/:id/confirm', orderController.confirm);
router.put('/:id/assign', orderController.assign);
router.put('/:id/self-assign', orderController.selfAssign);
router.put('/:id/in-transit', orderController.markInTransit);
router.put('/:id/arrived', orderController.markArrived);
router.put('/:id/deliver', uploadDeliveryVouchers, orderController.deliver);
router.put('/:id/cancel', orderController.cancel);

// Eliminar pedido (soft delete)
router.delete('/:id', orderController.remove);

// Pre-registro de pagos/intercambios por gerente/base
router.put('/:id/preregister', orderController.preregisterPaymentAndExchange);
router.delete('/:id/preregister', orderController.clearPreregistration);

module.exports = router;
