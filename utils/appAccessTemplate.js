const crypto = require('crypto');

// ============================================================
// ACCESO A LA APP POR WHATSAPP - plantillas del mensaje
//
// El GERENTE escribe plantillas con marcadores entre corchetes, por ejemplo
// [NOMBRE DEL CLIENTE] o [CREDENCIALES]. Al enviar se reemplazan con los
// datos del cliente. Los marcadores se reconocen con o sin tildes y en
// mayúsculas o minúsculas ([Contraseña] = [CONTRASENA]).
//
// IMPORTANTE: el frontend tiene una copia de esta lógica para la vista previa
// (src/utils/appAccess.js). Si cambias un marcador, cámbialo en ambos.
// ============================================================

/** Enlace de descarga por defecto: la ficha de la App en Google Play */
const DEFAULT_DOWNLOAD_URL = 'https://play.google.com/store/apps/details?id=pe.aloganagas.app';

const DEFAULT_TEMPLATE_NAME = 'Bienvenida y acceso a la App';

const DEFAULT_TEMPLATE_BODY = [
  '¡Hola, [NOMBRE DEL CLIENTE]! 👋',
  '¡Te damos la bienvenida a Aló Ganagas! 🔥',
  'Tu cuenta ya está creada. Ahora puedes descargar nuestra aplicación y realizar tus pedidos de gas, agua, accesorios y productos para tu hogar directamente desde tu celular.',
  '📲 DESCARGA NUESTRA APP:',
  '[ENLACE DE DESCARGA]',
  '🔐 TUS DATOS DE ACCESO:',
  '[CREDENCIALES]',
  '¡Gracias por confiar en Aló Ganagas!',
  'Siempre en tu hogar.'
].join('\n');

/** Texto cuando el mensaje no lleva la contraseña (el cliente ya tiene la suya) */
const PASSWORD_NOT_INCLUDED = 'la que ya tienes registrada';
const FORGOT_PASSWORD_HINT = '(Si no la recuerdas, toca «¿Olvidaste tu contraseña?» al ingresar)';

/**
 * Marcadores disponibles. key = forma normalizada (sin tildes, mayúsculas).
 * label = como se muestra en el editor.
 */
const PLACEHOLDERS = [
  { key: 'NOMBRE DEL CLIENTE', label: '[NOMBRE DEL CLIENTE]', description: 'Nombre completo del cliente' },
  { key: 'NOMBRE', label: '[NOMBRE]', description: 'Solo el primer nombre' },
  { key: 'ENLACE DE DESCARGA', label: '[ENLACE DE DESCARGA]', description: 'Enlace para descargar la App' },
  { key: 'CREDENCIALES', label: '[CREDENCIALES]', description: 'Usuario y contraseña, uno por línea' },
  { key: 'USUARIO', label: '[USUARIO]', description: 'Correo con el que ingresa' },
  { key: 'CONTRASENA', label: '[CONTRASEÑA]', description: 'Contraseña de acceso' },
  { key: 'CODIGO DE REFERIDO', label: '[CÓDIGO DE REFERIDO]', description: 'Código para invitar a otros' }
];

const PLACEHOLDER_KEYS = new Set(PLACEHOLDERS.map((p) => p.key));
const PLACEHOLDER_REGEX = /\[([^[\]\n]{1,40})\]/g;

const normalizeKey = (text) => String(text || '')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toUpperCase();

/** Marcadores (normalizados) que usa una plantilla */
const usedPlaceholders = (body) => {
  const found = new Set();
  String(body || '').replace(PLACEHOLDER_REGEX, (match, inner) => {
    const key = normalizeKey(inner);
    if (PLACEHOLDER_KEYS.has(key)) found.add(key);
    return match;
  });
  return found;
};

/** ¿La plantilla incluye las credenciales del cliente? (requisito para guardarla) */
const includesCredentials = (body) => {
  const used = usedPlaceholders(body);
  return used.has('CREDENCIALES') || (used.has('USUARIO') && used.has('CONTRASENA'));
};

const firstName = (fullName) => String(fullName || '').trim().split(/\s+/)[0] || '';

/**
 * Arma el mensaje final.
 * @param {string} body plantilla
 * @param {Object} data { full_name, email, referral_code, download_url, password }
 *   password = null → el mensaje no incluye la contraseña (el cliente usa la suya)
 */
const renderTemplate = (body, data = {}) => {
  const hasPassword = Boolean(data.password);
  const passwordText = hasPassword ? data.password : PASSWORD_NOT_INCLUDED;
  const credentials = [
    `👤 Usuario: ${data.email || ''}`,
    `🔑 Contraseña: ${passwordText}`,
    ...(hasPassword ? [] : [FORGOT_PASSWORD_HINT])
  ].join('\n');

  const values = {
    'NOMBRE DEL CLIENTE': String(data.full_name || '').trim(),
    NOMBRE: firstName(data.full_name),
    'ENLACE DE DESCARGA': data.download_url || DEFAULT_DOWNLOAD_URL,
    CREDENCIALES: credentials,
    USUARIO: data.email || '',
    CONTRASENA: passwordText,
    'CODIGO DE REFERIDO': data.referral_code || ''
  };

  return String(body || '').replace(PLACEHOLDER_REGEX, (match, inner) => {
    const key = normalizeKey(inner);
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match;
  });
};

// Contraseña nueva fácil de escribir en el celular: 4 letras + 4 números,
// sin caracteres que se confunden (0/o, 1/l/i).
const LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

const generateTempPassword = () => {
  const pick = (alphabet) => alphabet[crypto.randomInt(alphabet.length)];
  let letters = '';
  let digits = '';
  for (let i = 0; i < 4; i += 1) {
    letters += pick(LETTERS);
    digits += pick(DIGITS);
  }
  return `${letters}${digits}`;
};

/**
 * Número de WhatsApp en formato internacional (solo dígitos).
 * 9 dígitos que empiezan con 9 → Perú (51…). Devuelve null si no es válido.
 */
const toWhatsAppNumber = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 9 && digits.startsWith('9')) return `51${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return null;
};

/**
 * Enlace "clic para chatear": abre WhatsApp (App o WhatsApp Web) con el mensaje escrito.
 * Se usa api.whatsapp.com/send (el destino de wa.me) para que los emojis no se dañen
 * en la redirección.
 */
const buildWhatsAppUrl = (number, message) =>
  `https://api.whatsapp.com/send?phone=${number}&text=${encodeURIComponent(message || '')}`;

module.exports = {
  DEFAULT_DOWNLOAD_URL,
  DEFAULT_TEMPLATE_NAME,
  DEFAULT_TEMPLATE_BODY,
  PLACEHOLDERS,
  usedPlaceholders,
  includesCredentials,
  renderTemplate,
  generateTempPassword,
  toWhatsAppNumber,
  buildWhatsAppUrl
};
