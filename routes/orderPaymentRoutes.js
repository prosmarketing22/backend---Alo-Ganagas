const express = require('express');
const router = express.Router();
const orderPaymentController = require('../controllers/orderPaymentController');
const authMiddleware = require('../middleware/authMiddleware');

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Rutas especiales (deben ir antes de :id)
router.get('/summary', orderPaymentController.getSummaryByMethod);
router.get('/fise-with-dni', orderPaymentController.getFisePaymentsWithDni);

// CRUD basico
router.get('/order/:orderId', orderPaymentController.getByOrderId);
router.get('/:id', orderPaymentController.getById);
router.put('/:id', orderPaymentController.update);
router.delete('/:id', orderPaymentController.remove);

module.exports = router;
