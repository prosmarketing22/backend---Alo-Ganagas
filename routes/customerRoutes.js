const express = require('express');
const router = express.Router();
const customerController = require('../controllers/customerController');
const customerInsightController = require('../controllers/customerInsightController');
const specialPriceController = require('../controllers/specialPriceController');
const customerKitchenBalloonController = require('../controllers/customerKitchenBalloonController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Gestión de clientes (datos completos: contacto, deudas, crédito): Gerencia y Base
const staffOnly = [verificarToken, verificarRoles('GERENTE', 'BASE')];
// Lista básica para seleccionar cliente al crear pedidos (también el repartidor)
const internalStaff = [verificarToken, verificarRoles('GERENTE', 'BASE', 'REPARTIDOR')];

// =========================================
// RUTAS DE CLIENTES
// Todas requieren sesión: ninguna consulta de clientes es pública.
// (El registro desde la app valida el código de referido en /api/auth.)
// =========================================

// Indicadores y filtro "Registrado por" (antes de /:id)
router.get('/stats', ...staffOnly, customerController.getStats);
router.get('/registrars', ...staffOnly, customerController.getRegistrars);

// Consultas
router.get('/', ...staffOnly, customerController.getAll);
router.get('/list', ...internalStaff, customerController.list);
router.get('/birthdays', ...staffOnly, customerController.getBirthdays);
router.get('/by-code/:code', ...staffOnly, customerController.getByReferralCode);

// Vista 360 del cliente
router.get('/:id/profile', ...staffOnly, customerInsightController.getProfile);
// Contexto al registrar un pedido: comportamiento de pago, crédito y hábitos de compra
router.get('/:id/order-context', ...staffOnly, customerInsightController.getOrderContext);
router.get('/:id/history', ...staffOnly, customerInsightController.getHistory);
router.get('/:id/credit-ledger', ...staffOnly, customerInsightController.getCreditLedger);
router.get('/:id/orders', ...staffOnly, customerInsightController.getOrders);
router.get('/:id/wallet', ...staffOnly, customerInsightController.getWallet);
router.get('/:id/loans', ...staffOnly, customerInsightController.getLoans);

router.get('/:id', ...staffOnly, customerController.getById);
router.get('/:id/referrals', ...staffOnly, customerController.getReferrals);
router.get('/:id/pending-loans', ...staffOnly, customerController.checkPendingLoans);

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

router.get('/:id/prices', ...internalStaff, specialPriceController.getByCustomerId);
router.post('/:id/prices', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.create);
router.put('/:id/prices', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.upsert);
router.put('/:id/prices/:priceId', verificarToken, verificarRoles('GERENTE', 'BASE'), specialPriceController.update);
router.delete('/:id/prices/:priceId', verificarToken, verificarRoles('GERENTE'), specialPriceController.remove);

// =========================================
// BALONES QUE USA EL CLIENTE, POR COCINA
// (etiqueta «BALÓN QUE USAS» en la tienda de la App; solo Gerencia los configura)
// =========================================

router.get('/:id/kitchen-balloons', ...staffOnly, customerKitchenBalloonController.getByCustomer);
router.put('/:id/kitchen-balloons', verificarToken, verificarRoles('GERENTE'), customerKitchenBalloonController.replace);

module.exports = router;
