const express = require('express');
const router = express.Router();
const creditRiskController = require('../controllers/creditRiskController');
const verificarToken = require('../middleware/authMiddleware');
const { verificarRoles } = require('../middleware/rolMiddleware');

// Reglas de riesgo de cobranza: solo Gerencia
router.use(verificarToken, verificarRoles('GERENTE'));

router.get('/settings', creditRiskController.getSettings);
router.put('/settings', creditRiskController.updateSettings);
router.post('/preview', creditRiskController.preview);
router.post('/run', creditRiskController.runNow);
router.get('/customers', creditRiskController.getRiskCustomers);
router.post('/customers/:id/clear', creditRiskController.clearCustomer);

module.exports = router;
