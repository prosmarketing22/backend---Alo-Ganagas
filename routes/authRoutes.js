const express = require('express');
const router = express.Router();
const { login, verifyToken, register, validateReferrerCode } = require('../controllers/authController');

// POST /api/auth/login
router.post('/login', login);

// GET /api/auth/verify
router.get('/verify', verifyToken);

// POST /api/auth/register (registro público de clientes)
router.post('/register', register);

// GET /api/auth/validate-referrer/:code (validar código de referido)
router.get('/validate-referrer/:code', validateReferrerCode);

module.exports = router;
