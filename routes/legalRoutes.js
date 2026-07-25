const express = require('express');
const router = express.Router();
const verificarToken = require('../middleware/authMiddleware');
const verificarRol = require('../middleware/verificarRol');
const legalController = require('../controllers/legalController');

// ============================================================
// RUTAS LEGALES
// Lectura PUBLICA (sin token) - requerido por Google Play Console.
// Edicion restringida a rol GERENTE.
// ============================================================

// Publicas
router.get('/', legalController.getAllPublic);
router.get('/:type', legalController.getPublic);

// Solo GERENTE
router.put('/:type', verificarToken, verificarRol('GERENTE'), legalController.update);

module.exports = router;
