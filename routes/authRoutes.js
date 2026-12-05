const express = require('express');
const router = express.Router();
const { login, verifyToken, register, validateReferrerCode } = require('../controllers/authController');
const { forgotPassword, validateResetToken, resetPassword } = require('../controllers/passwordRecoveryController');

// POST /api/auth/login
router.post('/login', login);

// GET /api/auth/verify
router.get('/verify', verifyToken);

// POST /api/auth/register (registro público de clientes)
router.post('/register', register);

// GET /api/auth/validate-referrer/:code (validar código de referido)
router.get('/validate-referrer/:code', validateReferrerCode);

// Recuperación de contraseña por correo (públicas)
// POST /api/auth/forgot-password            { email }
router.post('/forgot-password', forgotPassword);
// POST /api/auth/reset-password/validate    { token }
router.post('/reset-password/validate', validateResetToken);
// POST /api/auth/reset-password             { token, password, password_confirmation }
router.post('/reset-password', resetPassword);

module.exports = router;
