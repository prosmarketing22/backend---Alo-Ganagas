// ============================================================
// EMAIL TEMPLATES - Correos con la marca Aló Ganagas
//
// HTML pensado para clientes de correo: tablas, estilos en línea, ancho 600px,
// botón "a prueba de balas" (celda con color de fondo) y versión en texto plano.
// El logo va incrustado (cid:) en los correos reales y como data URI en la
// vista previa del panel GERENTE.
// ============================================================

const BRAND = {
  primary: '#1565e6',
  primaryDark: '#0050ff',
  primaryLight: '#1e8cff',
  navy: '#0b2a66',
  text: '#3c4c68',
  muted: '#7a879c',
  soft: '#f2f7ff',
  pageBg: '#eaf1fb'
};

const LIMA_TZ = 'America/Lima';

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const firstName = (fullName) => {
  const first = String(fullName || '').trim().split(/\s+/)[0] || '';
  if (!first) return '';
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
};

const formatTime = (date) => new Intl.DateTimeFormat('es-PE', {
  timeZone: LIMA_TZ, hour: 'numeric', minute: '2-digit', hour12: true
}).format(new Date(date));

const formatDateTime = (date) => new Intl.DateTimeFormat('es-PE', {
  timeZone: LIMA_TZ, day: '2-digit', month: '2-digit', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true
}).format(new Date(date));

/** "990242448" -> "990 242 448" */
const formatPhone = (digits) => {
  const d = String(digits || '').replace(/\D/g, '');
  if (d.length === 9) return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
  return d;
};

/** Número para wa.me: celulares peruanos de 9 dígitos llevan el 51 delante. */
const whatsappNumber = (digits) => {
  const d = String(digits || '').replace(/\D/g, '');
  return d.length === 9 ? `51${d}` : d;
};

// ------------------------------------------------------------
// Piezas del diseño
// ------------------------------------------------------------

const button = (label, url) => `
  <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:30px auto 8px;">
    <tr>
      <td align="center" bgcolor="${BRAND.primary}" style="border-radius:12px;background:${BRAND.primary};background-image:linear-gradient(135deg,${BRAND.primaryDark} 0%,${BRAND.primaryLight} 100%);box-shadow:0 8px 20px rgba(21,101,230,0.30);">
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener"
           style="display:inline-block;padding:16px 38px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:12px;">
          ${escapeHtml(label)}
        </a>
      </td>
    </tr>
  </table>`;

const iconBadge = (emoji, bg = '#e8f1fe') => `
  <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto 18px;">
    <tr>
      <td align="center" valign="middle" width="72" height="72" bgcolor="${bg}"
          style="width:72px;height:72px;border-radius:36px;background:${bg};font-size:34px;line-height:72px;text-align:center;">
        ${emoji}
      </td>
    </tr>
  </table>`;

const noticeBox = ({ emoji, html, bg, border, color = BRAND.text }) => `
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="margin:22px 0 0;">
    <tr>
      <td style="background:${bg};border-left:4px solid ${border};border-radius:10px;padding:14px 16px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:21px;color:${color};">
        <span style="font-size:16px;">${emoji}</span>&nbsp; ${html}
      </td>
    </tr>
  </table>`;

const contactFooter = (contact) => {
  const phone = String(contact?.phone_number || '').replace(/\D/g, '');
  const whatsapp = String(contact?.whatsapp_number || '').replace(/\D/g, '');
  if (!phone && !whatsapp) return '';
  const chip = (href, label) => `
    <td style="padding:4px 5px;">
      <a href="${escapeHtml(href)}" target="_blank" rel="noopener"
         style="display:inline-block;padding:9px 16px;border-radius:999px;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.25);font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;font-weight:600;color:#ffffff;text-decoration:none;white-space:nowrap;">
        ${label}
      </a>
    </td>`;
  return `
    <p style="margin:0 0 12px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:600;color:#ffffff;">¿Necesitas ayuda? Estamos para ti</p>
    <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto 18px;">
      <tr>
        ${whatsapp ? chip(`https://wa.me/${whatsappNumber(whatsapp)}`, `💬 WhatsApp ${escapeHtml(formatPhone(whatsapp))}`) : ''}
        ${phone ? chip(`tel:+${whatsappNumber(phone)}`, `📞 ${escapeHtml(formatPhone(phone))}`) : ''}
      </tr>
    </table>`;
};

/**
 * Estructura común: encabezado azul con logo, tarjeta blanca y pie azul marino.
 */
const layout = ({ preheader, logoSrc, bodyHtml, contact, year = new Date().getFullYear() }) => `<!DOCTYPE html>
<html lang="es" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>Aló Ganagas</title>
  <style>
    body { margin:0; padding:0; width:100% !important; background:${BRAND.pageBg}; }
    a { color:${BRAND.primary}; }
    @media only screen and (max-width:620px) {
      .ag-container { width:100% !important; }
      .ag-outer { padding:12px 8px !important; }
      .ag-body { padding:30px 22px 26px !important; }
      .ag-header { padding:30px 20px 26px !important; }
      .ag-title { font-size:22px !important; line-height:28px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${BRAND.pageBg};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${BRAND.pageBg};">
    ${escapeHtml(preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;
  </div>
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" bgcolor="${BRAND.pageBg}" style="background:${BRAND.pageBg};">
    <tr>
      <td align="center" class="ag-outer" style="padding:32px 12px;">
        <table role="presentation" class="ag-container" width="600" border="0" cellspacing="0" cellpadding="0"
               style="width:600px;max-width:600px;background:#ffffff;border-radius:22px;overflow:hidden;box-shadow:0 10px 40px rgba(11,42,102,0.12);">
          <!-- Encabezado -->
          <tr>
            <td align="center" class="ag-header" bgcolor="${BRAND.primary}"
                style="padding:36px 24px 30px;background:${BRAND.primary};background-image:linear-gradient(135deg,${BRAND.primaryDark} 0%,${BRAND.primaryLight} 100%);">
              <img src="${escapeHtml(logoSrc)}" width="150" height="119" alt="Aló Ganagas"
                   style="display:block;margin:0 auto;width:150px;height:auto;max-width:150px;border:0;outline:none;text-decoration:none;">
              <p style="margin:8px 0 0;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;letter-spacing:2.5px;text-transform:uppercase;color:#dbe9ff;">
                Siempre en tu hogar
              </p>
            </td>
          </tr>
          <!-- Contenido -->
          <tr>
            <td class="ag-body" style="padding:40px 46px 34px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${BRAND.text};">
              ${bodyHtml}
            </td>
          </tr>
          <!-- Pie -->
          <tr>
            <td align="center" bgcolor="${BRAND.navy}" style="padding:28px 24px 26px;background:${BRAND.navy};">
              ${contactFooter(contact)}
              <p style="margin:0;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:700;color:#ffffff;">Aló Ganagas</p>
              <p style="margin:4px 0 0;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:#9fb3d9;">
                Este es un correo automático, por favor no lo respondas.<br>© ${year} Aló Ganagas · Todos los derechos reservados.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

const title = (text) => `
  <h1 class="ag-title" style="margin:0 0 16px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:25px;line-height:31px;font-weight:800;color:${BRAND.navy};text-align:center;">
    ${text}
  </h1>`;

const paragraph = (html, extra = '') => `
  <p style="margin:0 0 14px;font-size:15px;line-height:24px;color:${BRAND.text};${extra}">${html}</p>`;

const greeting = (name) => paragraph(name ? `Hola, <strong style="color:${BRAND.navy};">${escapeHtml(name)}</strong> 👋` : 'Hola 👋');

// ------------------------------------------------------------
// Correos
// ------------------------------------------------------------

/**
 * Correo con el enlace único para crear una nueva contraseña.
 */
const passwordResetEmail = ({ fullName, email, resetUrl, expiresMinutes, expiresAt, logoSrc, contact }) => {
  const name = firstName(fullName);
  const until = expiresAt ? ` (hasta las <strong>${escapeHtml(formatTime(expiresAt))}</strong>)` : '';
  const bodyHtml = `
    ${iconBadge('🔑')}
    ${title('Recupera tu contraseña')}
    ${greeting(name)}
    ${paragraph(`Recibimos una solicitud para restablecer la contraseña de tu cuenta de <strong>Aló Ganagas</strong> asociada a <a href="mailto:${escapeHtml(email)}" style="color:${BRAND.primary};text-decoration:none;font-weight:600;">${escapeHtml(email)}</a>.`)}
    ${paragraph('Presiona el botón para crear tu nueva contraseña:', 'margin-bottom:0;')}
    ${button('Crear nueva contraseña', resetUrl)}
    ${noticeBox({
      emoji: '⏱️',
      bg: '#fff7e6',
      border: '#f5a524',
      color: '#7a4b00',
      html: `Este enlace es único: vence en <strong>${expiresMinutes} minutos</strong>${until} y solo se puede usar una vez.`
    })}
    <p style="margin:22px 0 6px;font-size:13px;line-height:20px;color:${BRAND.muted};">¿El botón no funciona? Copia y pega este enlace en tu navegador:</p>
    <p style="margin:0;padding:12px 14px;background:${BRAND.soft};border-radius:10px;font-family:Consolas,'Courier New',monospace;font-size:12px;line-height:18px;word-break:break-all;">
      <a href="${escapeHtml(resetUrl)}" target="_blank" rel="noopener" style="color:${BRAND.primary};text-decoration:none;">${escapeHtml(resetUrl)}</a>
    </p>
    ${noticeBox({
      emoji: '🛡️',
      bg: '#eef4ff',
      border: BRAND.primary,
      html: '<strong>¿No pediste este cambio?</strong> Ignora este correo: tu contraseña actual seguirá funcionando. Aló Ganagas nunca te pedirá tu contraseña por teléfono ni por WhatsApp.'
    })}`;

  const text = [
    `Hola${name ? `, ${name}` : ''}:`,
    '',
    `Recibimos una solicitud para restablecer la contraseña de tu cuenta de Aló Ganagas (${email}).`,
    '',
    'Crea tu nueva contraseña con este enlace:',
    resetUrl,
    '',
    `El enlace es único: vence en ${expiresMinutes} minutos${expiresAt ? ` (hasta las ${formatTime(expiresAt)})` : ''} y solo se puede usar una vez.`,
    '',
    '¿No pediste este cambio? Ignora este correo: tu contraseña actual seguirá funcionando.',
    '',
    'Aló Ganagas · Gas a domicilio'
  ].join('\n');

  return {
    subject: '🔑 Recupera tu contraseña de Aló Ganagas',
    html: layout({
      preheader: `Crea una nueva contraseña para tu cuenta. El enlace vence en ${expiresMinutes} minutos.`,
      logoSrc,
      bodyHtml,
      contact
    }),
    text
  };
};

/**
 * Aviso de que la contraseña se cambió (seguridad: si no fue el usuario, puede reaccionar).
 */
const passwordChangedEmail = ({ fullName, email, changedAt, loginUrl, logoSrc, contact }) => {
  const name = firstName(fullName);
  const when = formatDateTime(changedAt || new Date());
  const bodyHtml = `
    ${iconBadge('✅', '#e8f7ee')}
    ${title('Tu contraseña fue actualizada')}
    ${greeting(name)}
    ${paragraph(`La contraseña de tu cuenta de <strong>Aló Ganagas</strong> (<span style="color:${BRAND.primary};font-weight:600;">${escapeHtml(email)}</span>) se cambió correctamente el <strong>${escapeHtml(when)}</strong>.`)}
    ${paragraph('Ya puedes iniciar sesión con tu nueva contraseña.', 'margin-bottom:0;')}
    ${button('Iniciar sesión', loginUrl)}
    ${noticeBox({
      emoji: '⚠️',
      bg: '#fdecec',
      border: '#e5484d',
      color: '#8a1f23',
      html: '<strong>¿No fuiste tú?</strong> Comunícate de inmediato con Aló Ganagas para proteger tu cuenta.'
    })}`;

  const text = [
    `Hola${name ? `, ${name}` : ''}:`,
    '',
    `La contraseña de tu cuenta de Aló Ganagas (${email}) se cambió correctamente el ${when}.`,
    `Inicia sesión aquí: ${loginUrl}`,
    '',
    '¿No fuiste tú? Comunícate de inmediato con Aló Ganagas para proteger tu cuenta.',
    '',
    'Aló Ganagas · Gas a domicilio'
  ].join('\n');

  return {
    subject: 'Tu contraseña de Aló Ganagas fue actualizada',
    html: layout({ preheader: 'Confirmamos el cambio de contraseña de tu cuenta.', logoSrc, bodyHtml, contact }),
    text
  };
};

/**
 * Correo de prueba del panel GERENTE.
 */
const testEmail = ({ fromName, fromEmail, logoSrc, contact }) => {
  const bodyHtml = `
    ${iconBadge('📬', '#e8f7ee')}
    ${title('¡El correo de envío funciona!')}
    ${paragraph('Este es un correo de prueba enviado desde el panel de <strong>Configuración → Correo de envío</strong> de Aló Ganagas.', 'text-align:center;')}
    ${paragraph(`Los correos de recuperación de contraseña saldrán como <strong>${escapeHtml(fromName)}</strong> &lt;${escapeHtml(fromEmail)}&gt;.`, 'text-align:center;')}
    ${noticeBox({
      emoji: '💡',
      bg: '#eef4ff',
      border: BRAND.primary,
      html: 'Si este correo llegó a <strong>Spam</strong>, márcalo como "No es spam" para que los próximos lleguen a la bandeja de entrada.'
    })}`;

  return {
    subject: '✅ Prueba de correo de Aló Ganagas',
    html: layout({ preheader: 'La configuración del correo de envío funciona correctamente.', logoSrc, bodyHtml, contact }),
    text: `¡El correo de envío funciona!\n\nLos correos de recuperación de contraseña saldrán como ${fromName} <${fromEmail}>.\n\nAló Ganagas`
  };
};

module.exports = {
  escapeHtml,
  firstName,
  passwordResetEmail,
  passwordChangedEmail,
  testEmail
};
