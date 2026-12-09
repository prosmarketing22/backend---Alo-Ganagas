const express = require('express');
const router = express.Router();
const controller = require('../controllers/specialPriceAdjustmentController');
const manual = require('../controllers/specialPriceCampaignController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Ajuste masivo de precios especiales: exclusivo de Gerencia
router.use(verificarToken, verificarRoles('GERENTE'));

// Ajuste manual por cliente, trabajado por grupos (lotes) con avance guardado
router.get('/manual/active', manual.getActive);
router.post('/manual', manual.start);
router.patch('/manual/:id', manual.update);
router.post('/manual/:id/finish', manual.finish);
router.get('/manual/:id/customers', manual.listCustomers);
router.post('/manual/:id/save', manual.save);
router.post('/manual/:id/customers/:customerId/restore', manual.restoreCustomer);
router.get('/manual/:id/changes', manual.listChanges);

router.get('/options', controller.getOptions);
router.post('/preview', controller.preview);
router.get('/', controller.list);
router.post('/', controller.apply);
router.get('/:id/items', controller.getItems);
router.post('/:id/revert', controller.revert);

module.exports = router;
