const pool = require('../config/db');
const { encrypt, decrypt } = require('../utils/secretBox');

// ============================================================
// EMAIL SETTINGS MODEL - Cuenta de Gmail desde la que salen los correos
// del aplicativo (recuperación de contraseña). La configura el GERENTE.
//
// - Solo Gmail: servidor smtp.gmail.com, puerto 465 con SSL. El GERENTE pone
//   su correo de Gmail y una "contraseña de aplicación" de Google.
// - Tabla de una sola fila (id = 1).
// - La contraseña se guarda cifrada (utils/secretBox) y NUNCA se devuelve al
//   frontend: solo se informa si existe (has_password).
// - last_status_* guarda el resultado del último envío o prueba para que el
//   GERENTE vea si el correo está funcionando.
// ============================================================

const GMAIL = { host: 'smtp.gmail.com', port: 465, secure: true };
const DEFAULT_FROM_NAME = 'Aló Ganagas';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ensureSchema = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS email_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      smtp_user VARCHAR(150),
      smtp_password_enc TEXT,
      from_name VARCHAR(100) NOT NULL DEFAULT 'Aló Ganagas',
      last_status VARCHAR(10),
      last_status_at TIMESTAMPTZ,
      last_status_source VARCHAR(20),
      last_error TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      user_id_modification INTEGER
    )
  `);
  await pool.query(`
    INSERT INTO email_settings (id, from_name) VALUES (1, $1)
    ON CONFLICT (id) DO NOTHING
  `, [DEFAULT_FROM_NAME]);
};

const getRow = async () => {
  const result = await pool.query('SELECT * FROM email_settings WHERE id = 1');
  return result.rows[0] || null;
};

/** Datos completos para conectarse a Gmail (contraseña descifrada). null si falta algo. */
const toTransportConfig = (row) => {
  if (!row) return null;
  const password = decrypt(row.smtp_password_enc);
  if (!row.smtp_user || !password) return null;
  return {
    ...GMAIL,
    user: row.smtp_user,
    password,
    fromName: row.from_name || DEFAULT_FROM_NAME,
    fromEmail: row.smtp_user
  };
};

const getTransportConfig = async () => toTransportConfig(await getRow());

/** Lo que ve el GERENTE (sin la contraseña). */
const toPublic = (row) => {
  const hasPassword = Boolean(row?.smtp_password_enc);
  const passwordReadable = hasPassword && decrypt(row.smtp_password_enc) !== null;
  return {
    smtp_user: row?.smtp_user || '',
    from_name: row?.from_name || DEFAULT_FROM_NAME,
    has_password: hasPassword && passwordReadable,
    // La clave de cifrado cambió: hay que volver a ingresar la contraseña
    password_unreadable: hasPassword && !passwordReadable,
    configured: Boolean(toTransportConfig(row)),
    last_status: row?.last_status || null,
    last_status_at: row?.last_status_at || null,
    last_status_source: row?.last_status_source || null,
    last_error: row?.last_error || null,
    updated_at: row?.updated_at || null
  };
};

const getPublicSettings = async () => toPublic(await getRow());

/**
 * Valida y normaliza lo enviado por el GERENTE.
 * @returns {{ error: string } | { data: object }}
 */
const validateInput = (body, current) => {
  const smtpUser = String(body?.smtp_user || '').trim().toLowerCase();
  if (!smtpUser) return { error: 'Ingresa el correo de Gmail' };
  if (!EMAIL_REGEX.test(smtpUser) || smtpUser.length > 150) {
    return { error: 'Ingresa un correo de Gmail válido' };
  }

  const fromName = String(body?.from_name || '').trim() || DEFAULT_FROM_NAME;
  if (fromName.length > 100) return { error: 'El nombre del remitente no debe exceder 100 caracteres' };
  if (/[<>"\r\n]/.test(fromName)) return { error: 'El nombre del remitente no puede contener < > " ni saltos de línea' };

  // Google muestra la contraseña de aplicación en grupos ("abcd efgh ijkl mnop"):
  // se quitan los espacios. Si no llega, se conserva la guardada.
  const typed = typeof body?.smtp_password === 'string' ? body.smtp_password : '';
  const password = typed.replace(/\s+/g, '');
  if (password.length > 100) return { error: 'La contraseña de aplicación no es válida' };
  const keepsPassword = !password && current?.smtp_password_enc && decrypt(current.smtp_password_enc) !== null;
  if (!password && !keepsPassword) return { error: 'Ingresa la contraseña de aplicación de Gmail' };

  return { data: { smtp_user: smtpUser, password: password || null, from_name: fromName } };
};

const updateSettings = async (data, userId) => {
  const passwordEnc = data.password ? encrypt(data.password) : null;
  const result = await pool.query(`
    UPDATE email_settings SET
      smtp_user = $1,
      smtp_password_enc = COALESCE($2, smtp_password_enc),
      from_name = $3,
      -- La configuración cambió: el estado anterior ya no aplica
      last_status = NULL,
      last_status_at = NULL,
      last_status_source = NULL,
      last_error = NULL,
      updated_at = NOW(),
      user_id_modification = $4
    WHERE id = 1
    RETURNING *
  `, [data.smtp_user, passwordEnc, data.from_name, userId || null]);
  return result.rows[0];
};

/** Guarda el resultado del último envío/prueba (source: TEST | VERIFY | RECOVERY | CHANGED). */
const recordStatus = async ({ ok, error = null, source }) => {
  try {
    await pool.query(`
      UPDATE email_settings
         SET last_status = $1, last_status_at = NOW(), last_status_source = $2, last_error = $3
       WHERE id = 1
    `, [ok ? 'OK' : 'ERROR', source, ok ? null : String(error || '').slice(0, 500)]);
  } catch (err) {
    console.error('[email-settings] No se pudo guardar el estado del envío:', err.message);
  }
};

module.exports = {
  ensureSchema,
  getRow,
  getTransportConfig,
  getPublicSettings,
  toPublic,
  validateInput,
  updateSettings,
  recordStatus
};
