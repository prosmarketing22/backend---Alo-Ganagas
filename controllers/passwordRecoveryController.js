const passwordResetModel = require('../models/passwordResetModel');
const emailSettingsModel = require('../models/emailSettingsModel');
const emailService = require('../services/emailService');
const { passwordResetEmail, passwordChangedEmail, firstName } = require('../services/emailTemplates');
const { getClientIp, createRateLimiter } = require('../utils/rateLimiter');

// ============================================================
// PASSWORD RECOVERY CONTROLLER - "¿Olvidaste tu contraseña?" (público, sin token)
//
// 1. POST /api/auth/forgot-password            { email }
//    Si el correo está registrado, envía un correo con un enlace único.
// 2. POST /api/auth/reset-password/validate    { token }
//    La página del enlace comprueba que siga vigente antes de mostrar el formulario.
// 3. POST /api/auth/reset-password             { token, password, password_confirmation }
//    Cambia la contraseña (una sola vez) y avisa por correo del cambio.
// ============================================================

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Por IP: frena a quien prueba muchos correos o tokens seguidos
const forgotLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const tokenLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 });

const TOKEN_ERRORS = {
  INVALID: 'Este enlace no es válido o fue reemplazado por uno más reciente. Solicita un nuevo correo de recuperación.',
  EXPIRED: `Este enlace venció. Por seguridad, cada enlace dura ${passwordResetModel.TOKEN_TTL_MINUTES} minutos. Solicita uno nuevo.`,
  USED: 'Ya cambiaste tu contraseña con este enlace. Si necesitas cambiarla otra vez, solicita un nuevo correo.',
  INACTIVE: 'Esta cuenta está desactivada. Comunícate con Aló Ganagas para reactivarla.'
};

const NOT_CONFIGURED_MESSAGE = 'La recuperación por correo aún no está disponible. Comunícate con Aló Ganagas para restablecer tu contraseña.';

/** "prosmarketing22@gmail.com" -> "pr•••••••••••2@gmail.com" */
const maskEmail = (email) => {
  const [local, domain] = String(email || '').split('@');
  if (!local || !domain) return email;
  if (local.length <= 2) return `${local[0]}•••@${domain}`;
  return `${local.slice(0, 2)}${'•'.repeat(Math.min(Math.max(local.length - 3, 3), 10))}${local.slice(-1)}@${domain}`;
};

const tooMany = (res, retryAfterSeconds) => {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return res.status(429).json({
    success: false,
    code: 'TOO_MANY_REQUESTS',
    error: `Hiciste demasiados intentos. Espera ${minutes} minuto${minutes === 1 ? '' : 's'} e inténtalo de nuevo.`,
    retry_after_seconds: retryAfterSeconds
  });
};

/**
 * POST /api/auth/forgot-password
 */
const forgotPassword = async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email) {
    return res.status(400).json({ success: false, code: 'EMAIL_REQUIRED', error: 'Ingresa tu correo electrónico' });
  }
  if (!EMAIL_REGEX.test(email) || email.length > 100) {
    return res.status(400).json({ success: false, code: 'EMAIL_INVALID', error: 'El formato del correo electrónico no es válido' });
  }

  const ip = getClientIp(req);
  const limit = forgotLimiter(ip);
  if (!limit.allowed) return tooMany(res, limit.retryAfterSeconds);

  try {
    const user = await passwordResetModel.findUserByEmail(email);
    if (!user) {
      return res.status(404).json({
        success: false,
        code: 'EMAIL_NOT_FOUND',
        error: 'Este correo no está registrado en Aló Ganagas. Revisa que esté bien escrito o crea una cuenta nueva.'
      });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ success: false, code: 'ACCOUNT_INACTIVE', error: TOKEN_ERRORS.INACTIVE });
    }

    const config = await emailSettingsModel.getTransportConfig();
    if (!config || !config.fromEmail) {
      return res.status(503).json({ success: false, code: 'EMAIL_NOT_CONFIGURED', error: NOT_CONFIGURED_MESSAGE });
    }

    const recent = await passwordResetModel.getRecentRequests(user.id);
    const cooldown = passwordResetModel.RESEND_COOLDOWN_SECONDS;
    if (recent.seconds_since_last !== null && recent.seconds_since_last < cooldown) {
      const wait = cooldown - recent.seconds_since_last;
      return res.status(429).json({
        success: false,
        code: 'RESEND_COOLDOWN',
        error: `Ya te enviamos un correo. Podrás pedir otro en ${wait} segundos.`,
        retry_after_seconds: wait
      });
    }
    if (recent.last_hour >= passwordResetModel.MAX_REQUESTS_PER_HOUR) {
      return res.status(429).json({
        success: false,
        code: 'TOO_MANY_REQUESTS',
        error: 'Pediste demasiados correos en la última hora. Revisa tu bandeja de entrada y la carpeta de Spam, o inténtalo más tarde.'
      });
    }

    const { id, token, expiresAt } = await passwordResetModel.createToken(user.id, ip);
    const resetUrl = `${emailService.getPublicWebUrl()}/reset-password?token=${encodeURIComponent(token)}`;

    try {
      await emailService.send({
        to: user.email,
        source: 'RECOVERY',
        build: (ctx) => passwordResetEmail({
          fullName: user.full_name,
          email: user.email,
          resetUrl,
          expiresMinutes: passwordResetModel.TOKEN_TTL_MINUTES,
          expiresAt,
          ...ctx
        })
      });
    } catch (error) {
      await passwordResetModel.deleteToken(id).catch(() => {});
      if (error.code === 'EMAIL_NOT_CONFIGURED') {
        return res.status(503).json({ success: false, code: 'EMAIL_NOT_CONFIGURED', error: NOT_CONFIGURED_MESSAGE });
      }
      return res.status(502).json({
        success: false,
        code: 'EMAIL_SEND_FAILED',
        error: 'No pudimos enviar el correo en este momento. Inténtalo de nuevo en unos minutos o comunícate con Aló Ganagas.'
      });
    }

    // Solo vale el último correo enviado
    await passwordResetModel.revokeOthers(user.id, id);

    res.json({
      success: true,
      message: 'Te enviamos un correo con el enlace para crear tu nueva contraseña.',
      data: {
        email_masked: maskEmail(user.email),
        expires_minutes: passwordResetModel.TOKEN_TTL_MINUTES,
        resend_after_seconds: cooldown
      }
    });
  } catch (error) {
    console.error('Error en recuperación de contraseña:', error);
    res.status(500).json({ success: false, error: 'Error interno del servidor. Inténtalo de nuevo.' });
  }
};

/**
 * POST /api/auth/reset-password/validate
 */
const validateResetToken = async (req, res) => {
  const limit = tokenLimiter(getClientIp(req));
  if (!limit.allowed) return tooMany(res, limit.retryAfterSeconds);

  try {
    const row = await passwordResetModel.findToken(req.body?.token);
    const state = passwordResetModel.getTokenState(row);
    if (state !== 'VALID') {
      return res.status(400).json({ success: false, code: `TOKEN_${state}`, error: TOKEN_ERRORS[state] });
    }
    res.json({
      success: true,
      data: {
        first_name: firstName(row.full_name),
        email_masked: maskEmail(row.email),
        expires_at: row.expires_at
      }
    });
  } catch (error) {
    console.error('Error al validar enlace de recuperación:', error);
    res.status(500).json({ success: false, error: 'Error interno del servidor. Inténtalo de nuevo.' });
  }
};

/**
 * POST /api/auth/reset-password
 */
const resetPassword = async (req, res) => {
  const limit = tokenLimiter(getClientIp(req));
  if (!limit.allowed) return tooMany(res, limit.retryAfterSeconds);

  const { token, password, password_confirmation: confirmation } = req.body || {};
  const passwordError = passwordResetModel.validateNewPassword(password, confirmation);
  if (passwordError) {
    return res.status(400).json({ success: false, code: 'INVALID_PASSWORD', error: passwordError });
  }

  try {
    const result = await passwordResetModel.resetPassword(token, password);
    if (result.state !== 'VALID') {
      return res.status(400).json({ success: false, code: `TOKEN_${result.state}`, error: TOKEN_ERRORS[result.state] });
    }

    // Aviso de seguridad por correo (si falla, el cambio de contraseña ya quedó hecho)
    const { user } = result;
    emailService.send({
      to: user.email,
      source: 'CHANGED',
      build: (ctx) => passwordChangedEmail({
        fullName: user.full_name,
        email: user.email,
        changedAt: new Date(),
        loginUrl: `${emailService.getPublicWebUrl()}/login`,
        ...ctx
      })
    }).catch(() => {});

    res.json({
      success: true,
      message: 'Tu contraseña se actualizó correctamente. Ya puedes iniciar sesión.',
      data: { email: user.email }
    });
  } catch (error) {
    console.error('Error al restablecer contraseña:', error);
    res.status(500).json({ success: false, error: 'Error interno del servidor. Inténtalo de nuevo.' });
  }
};

module.exports = { forgotPassword, validateResetToken, resetPassword, maskEmail };
