const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const emailSettingsController = require('../controllers/emailSettingsController');

// ============================================================
// CORREO DE ENVÍO (cuenta SMTP de la empresa) - Solo GERENTE
// ============================================================

router.use(verificarToken, verificarRol('GERENTE'));

router.get('/', emailSettingsController.get);
router.put('/', emailSettingsController.update);
router.post('/test', emailSettingsController.sendTest);
router.get('/preview', emailSettingsController.preview);

module.exports = router;
