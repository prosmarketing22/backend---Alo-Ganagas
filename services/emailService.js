const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const emailSettingsModel = require('../models/emailSettingsModel');
const customerServiceModel = require('../models/customerServiceModel');

// ============================================================
// EMAIL SERVICE - Envío de correos por Gmail (SMTP) con la cuenta que configuró el
// GERENTE (Configuración → Correo de envío). Guarda el resultado de cada envío para
// que el panel muestre si el correo está funcionando.
// ============================================================

const LOGO_PATH = path.join(__dirname, '..', 'assets', 'email', 'logo.png');
const LOGO_CID = 'logo@aloganagas';

let logoDataUri = null;
/** Logo como data URI (vista previa en el navegador, donde cid: no existe). */
const getLogoDataUri = () => {
  if (!logoDataUri) logoDataUri = `data:image/png;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}`;
  return logoDataUri;
};

const logoAttachment = () => ({ filename: 'aloganagas-logo.png', path: LOGO_PATH, cid: LOGO_CID });

/** URL pública del aplicativo web (para los enlaces del correo). No se toma del request. */
const getPublicWebUrl = () => {
  const fallback = process.env.NODE_ENV === 'production' ? 'https://aloganagas.com.pe' : 'http://localhost:3024';
  return String(process.env.PUBLIC_WEB_URL || fallback).replace(/\/+$/, '');
};

/** Teléfono y WhatsApp de atención para el pie del correo (si fallan, el correo sale sin ellos). */
const getContact = async () => {
  try {
    const settings = await customerServiceModel.getSettings();
    return { phone_number: settings?.phone_number, whatsapp_number: settings?.whatsapp_number };
  } catch {
    return {};
  }
};

const createTransport = (config) => nodemailer.createTransport({
  host: config.host,
  port: config.port,
  secure: config.secure,
  // En 587 se exige STARTTLS: la contraseña nunca viaja sin cifrar
  requireTLS: !config.secure && config.port === 587,
  auth: { user: config.user, pass: config.password },
  connectionTimeout: 15000,
  greetingTimeout: 10000,
  socketTimeout: 20000
});

/** Traduce los errores de Gmail/SMTP a algo que el GERENTE pueda corregir. */
const friendlyError = (error) => {
  const code = error?.code || '';
  const responseCode = Number(error?.responseCode) || 0;
  const raw = String(error?.response || error?.message || '').slice(0, 200);
  if (code === 'EAUTH' || responseCode === 535 || responseCode === 534) {
    return 'Gmail rechazó el correo o la contraseña. Usa una "contraseña de aplicación" de Google (16 letras), no la contraseña normal de tu Gmail, y revisa que la verificación en 2 pasos esté activa.';
  }
  if (code === 'EDNS' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'El servidor no pudo encontrar a Gmail (sin internet o DNS). Inténtalo de nuevo en unos minutos.';
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNECTION' || code === 'ECONNREFUSED' || code === 'ESOCKET' || code === 'ECONNRESET') {
    return 'No se pudo conectar con Gmail desde el servidor. Puede que el servidor bloquee la salida de correo (puerto 465); comunícate con soporte técnico.';
  }
  if (code === 'EENVELOPE' || responseCode === 550 || responseCode === 553 || responseCode === 554) {
    return `El servidor no aceptó el remitente o el destinatario: ${raw}`;
  }
  return `Error de Gmail: ${raw || 'desconocido'}`;
};

class EmailError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Prueba conexión + autenticación sin enviar nada. */
const verifyConfig = async (config) => {
  const transport = createTransport(config);
  try {
    await transport.verify();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: friendlyError(error) };
  } finally {
    transport.close();
  }
};

/**
 * Envía un correo con la configuración guardada.
 * @param {{ to: string, build: (ctx) => {subject, html, text}, source: string }} params
 *        build recibe { logoSrc, contact, fromName, fromEmail } y arma el correo.
 */
const send = async ({ to, build, source }) => {
  const config = await emailSettingsModel.getTransportConfig();
  if (!config || !config.fromEmail) {
    throw new EmailError('EMAIL_NOT_CONFIGURED', 'El correo de envío no está configurado');
  }

  const contact = await getContact();
  const message = build({ logoSrc: `cid:${LOGO_CID}`, contact, fromName: config.fromName, fromEmail: config.fromEmail });
  const transport = createTransport(config);
  try {
    await transport.sendMail({
      from: { name: config.fromName, address: config.fromEmail },
      to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      attachments: [logoAttachment()]
    });
    await emailSettingsModel.recordStatus({ ok: true, source });
  } catch (error) {
    const friendly = friendlyError(error);
    console.error(`[email] Falló el envío (${source}):`, error?.code || '', error?.message);
    await emailSettingsModel.recordStatus({ ok: false, error: friendly, source });
    throw new EmailError('EMAIL_SEND_FAILED', friendly);
  } finally {
    transport.close();
  }
};

module.exports = {
  EmailError,
  getLogoDataUri,
  getPublicWebUrl,
  getContact,
  verifyConfig,
  send
};
