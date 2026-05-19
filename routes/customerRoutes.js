const express = require('express');
const router = express.Router();
const customerController = require('../controllers/customerController');
const specialPriceController = require('../controllers/specialPriceController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// =========================================
// RUTAS DE CLIENTES
// =========================================

// Rutas públicas para consulta
router.get('/', customerController.getAll);
router.get('/list', customerController.list);
router.get('/birthdays', customerController.getBirthdays);
router.get('/by-code/:code', customerController.getByReferralCode);
router.get('/:id', customerController.getById);
router.get('/:id/referrals', customerController.getReferrals);
router.get('/:id/pending-loans', customerController.checkPendingLoans);

// Rutas protegidas
router.post('/', verificarToken, verificarRoles('GERENTE', 'BASE'), customerController.create);
router.put('/:id', verificarToken, verificarRoles('GERENTE', 'BASE'), customerController.update);
router.patch('/:id/deactivate', verificarToken, verificarRoles('GERENTE', 'BASE'), customerController.deactivate);
router.patch('/:id/activate', verificarToken, verificarRoles('GERENTE', 'BASE'), customerController.activate);
router.delete('/:id', verificarToken, verificarRoles('GERENTE'), customerController.remove);
router.put('/:id/loyalty-level', verificarToken, verificarRoles('GERENTE'), customerController.updateLoyaltyLevel);

// =========================================
// RUTAS DE PRECIOS ESPECIALES (anidadas en customer)
// =========================================

router.get('/:id/prices', specialPriceController.getByCustomerId);
router.post('/:id/prices', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.create);
router.put('/:id/prices', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.upsert);
router.put('/:id/prices/:priceId', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.update);
router.delete('/:id/prices/:priceId', verificarToken, verificarRoles('GERENTE'), specialPriceController.remove);

module.exports = router;
