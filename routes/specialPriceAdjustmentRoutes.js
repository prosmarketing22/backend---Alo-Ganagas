const express = require('express');
const router = express.Router();
const controller = require('../controllers/specialPriceAdjustmentController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Ajuste masivo de precios especiales: exclusivo de Gerencia
router.use(verificarToken, verificarRoles('GERENTE'));

router.get('/options', controller.getOptions);
router.post('/preview', controller.preview);
router.get('/', controller.list);
router.post('/', controller.apply);
router.get('/:id/items', controller.getItems);
router.post('/:id/revert', controller.revert);

module.exports = router;
