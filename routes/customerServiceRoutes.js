const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const customerServiceController = require('../controllers/customerServiceController');

// ============================================================
// HORARIO DE ATENCION Y CANALES DE CONTACTO
// Lectura PUBLICA (portal cliente / APK). Edicion solo GERENTE.
// ============================================================

router.get('/', customerServiceController.getPublic);

router.put('/', verificarToken, verificarRol('GERENTE'), customerServiceController.update);

module.exports = router;
