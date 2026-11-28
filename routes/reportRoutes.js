const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Todos los reportes: solo Gerencia
router.use(verificarToken, verificarRoles('GERENTE'));

router.get('/payment-behavior', reportController.getPaymentBehavior);
router.get('/credits', reportController.getCredits);
router.get('/wallet', reportController.getWallet);
router.get('/customers', reportController.getCustomers);
router.get('/sales', reportController.getSales);
router.get('/purchase-frequency', reportController.getPurchaseFrequency);
router.get('/customer-products', reportController.getCustomerProducts);

module.exports = router;
