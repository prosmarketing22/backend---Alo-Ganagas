const emailSettingsModel = require('../models/emailSettingsModel');
const emailService = require('../services/emailService');
const { passwordResetEmail, passwordChangedEmail, testEmail } = require('../services/emailTemplates');
const passwordResetModel = require('../models/passwordResetModel');

// ============================================================
// EMAIL SETTINGS CONTROLLER - Correo de envío con Gmail (solo GERENTE)
// ============================================================

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * GET /api/email-settings
 */
const get = async (req, res) => {
  try {
    const data = await emailSettingsModel.getPublicSettings();
    res.json({ success: true, data });
  } catch (error) {
    console.error('Error al obtener el correo de envío:', error);
    res.status(500).json({ success: false, error: 'Error al obtener la configuración del correo' });
  }
};

/**
 * PUT /api/email-settings
 * Guarda y luego verifica la conexión (usuario/contraseña) sin enviar correos.
 */
const update = async (req, res) => {
  try {
    const current = await emailSettingsModel.getRow();
    const parsed = emailSettingsModel.validateInput(req.body, current);
    if (parsed.error) {
      return res.status(400).json({ success: false, error: parsed.error });
    }

    const row = await emailSettingsModel.updateSettings(parsed.data, req.user?.id);
    const config = await emailSettingsModel.getTransportConfig();
    const verification = config ? await emailService.verifyConfig(config) : { ok: false, error: 'Faltan datos de conexión' };
    await emailSettingsModel.recordStatus({ ok: verification.ok, error: verification.error, source: 'VERIFY' });

    res.json({
      success: true,
      message: verification.ok
        ? 'Configuración guardada. La conexión con Gmail funciona.'
        : 'Configuración guardada, pero no se pudo conectar con Gmail.',
      data: await emailSettingsModel.getPublicSettings(),
      verification,
      updated_at: row?.updated_at
    });
  } catch (error) {
    console.error('Error al guardar el correo de envío:', error);
    res.status(500).json({ success: false, error: 'Error al guardar la configuración del correo' });
  }
};

/**
 * POST /api/email-settings/test   { to? }
 * Envía un correo de prueba (por defecto al correo del GERENTE).
 */
const sendTest = async (req, res) => {
  const to = String(req.body?.to || req.user?.email || '').trim().toLowerCase();
  if (!EMAIL_REGEX.test(to) || to.length > 150) {
    return res.status(400).json({ success: false, error: 'Ingresa un correo válido para la prueba' });
  }
  try {
    await emailService.send({
      to,
      source: 'TEST',
      build: (ctx) => testEmail(ctx)
    });
    res.json({
      success: true,
      message: `Correo de prueba enviado a ${to}. Revisa la bandeja de entrada (y la carpeta de Spam).`,
      data: await emailSettingsModel.getPublicSettings()
    });
  } catch (error) {
    if (error instanceof emailService.EmailError) {
      const status = error.code === 'EMAIL_NOT_CONFIGURED' ? 400 : 502;
      const message = error.code === 'EMAIL_NOT_CONFIGURED'
        ? 'Primero guarda la configuración del correo de envío.'
        : error.message;
      return res.status(status).json({ success: false, error: message, data: await emailSettingsModel.getPublicSettings() });
    }
    console.error('Error al enviar el correo de prueba:', error);
    res.status(500).json({ success: false, error: 'Error al enviar el correo de prueba' });
  }
};

/**
 * GET /api/email-settings/preview?type=reset|changed|test
 * HTML del correo con datos de ejemplo, para verlo en el panel.
 */
const preview = async (req, res) => {
  try {
    const type = String(req.query?.type || 'reset');
    const settings = await emailSettingsModel.getPublicSettings();
    const ctx = {
      logoSrc: emailService.getLogoDataUri(),
      contact: await emailService.getContact(),
      fromName: settings.from_name,
      fromEmail: settings.smtp_user || 'empresa@gmail.com'
    };
    const webUrl = emailService.getPublicWebUrl();
    const sample = { fullName: 'María Pérez', email: 'maria.perez@gmail.com' };

    let message;
    if (type === 'changed') {
      message = passwordChangedEmail({ ...sample, changedAt: new Date(), loginUrl: `${webUrl}/login`, ...ctx });
    } else if (type === 'test') {
      message = testEmail(ctx);
    } else {
      message = passwordResetEmail({
        ...sample,
        resetUrl: `${webUrl}/reset-password?token=EJEMPLO-ENLACE-UNICO`,
        expiresMinutes: passwordResetModel.TOKEN_TTL_MINUTES,
        expiresAt: new Date(Date.now() + passwordResetModel.TOKEN_TTL_MINUTES * 60 * 1000),
        ...ctx
      });
    }
    res.json({
      success: true,
      data: {
        subject: message.subject,
        from: `${ctx.fromName} <${ctx.fromEmail}>`,
        html: message.html
      }
    });
  } catch (error) {
    console.error('Error al generar la vista previa del correo:', error);
    res.status(500).json({ success: false, error: 'Error al generar la vista previa' });
  }
};

module.exports = { get, update, sendTest, preview };
