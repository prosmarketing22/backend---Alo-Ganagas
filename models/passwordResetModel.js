const crypto = require('crypto');
const bcrypt = require('bcrypt');
const pool = require('../config/db');
const passwordVault = require('./customerPasswordVault');

// ============================================================
// PASSWORD RESET MODEL - Enlaces únicos de recuperación de contraseña
//
// - El enlace lleva un token aleatorio de 256 bits; en la BD solo se guarda
//   su SHA-256 (si alguien lee la tabla no puede usar los enlaces).
// - Cada enlace sirve una sola vez y vence a los TOKEN_TTL_MINUTES.
// - Al pedir un enlace nuevo se anulan los anteriores del mismo usuario.
// ============================================================

const TOKEN_TTL_MINUTES = 60;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_REQUESTS_PER_HOUR = 5;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 72; // límite de bcrypt

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const ensureSchema = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      requested_ip VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
      ON password_reset_tokens (user_id, created_at DESC)
  `);
};

/** Usuario dueño del correo (sin importar mayúsculas), activo o no. */
const findUserByEmail = async (email) => {
  const result = await pool.query(`
    SELECT id, full_name, email, status
      FROM users
     WHERE LOWER(email) = LOWER($1)
     ORDER BY (status = 'active') DESC, id ASC
     LIMIT 1
  `, [email]);
  return result.rows[0] || null;
};

/** Pedidos recientes del usuario, para limitar reenvíos. */
const getRecentRequests = async (userId) => {
  const result = await pool.query(`
    SELECT COUNT(*)::int AS last_hour,
           EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int AS seconds_since_last
      FROM password_reset_tokens
     WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'
  `, [userId]);
  return result.rows[0];
};

/**
 * Crea un enlace nuevo. Los anteriores se anulan con revokeOthers solo cuando el
 * correo nuevo salió bien (si el envío falla, el enlace anterior sigue sirviendo).
 * @returns {{ id, token, expiresAt }}
 */
const createToken = async (userId, ip) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const result = await pool.query(`
    INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, requested_ip)
    VALUES ($1, $2, NOW() + make_interval(mins => $3::int), $4)
    RETURNING id, expires_at
  `, [userId, hashToken(token), TOKEN_TTL_MINUTES, ip ? String(ip).slice(0, 64) : null]);
  return { id: result.rows[0].id, token, expiresAt: result.rows[0].expires_at };
};

/** Anula los demás enlaces sin usar del usuario: solo vale el último correo. */
const revokeOthers = async (userId, keepId) => {
  await pool.query(`
    UPDATE password_reset_tokens SET revoked_at = NOW()
     WHERE user_id = $1 AND id <> $2 AND used_at IS NULL AND revoked_at IS NULL
  `, [userId, keepId]);
};

/** Si el correo no se pudo enviar, el enlace no debe quedar vivo ni contar como pedido. */
const deleteToken = async (id) => {
  await pool.query('DELETE FROM password_reset_tokens WHERE id = $1', [id]);
};

/** Estado de un token: VALID | INVALID | EXPIRED | USED | INACTIVE */
const getTokenState = (row) => {
  if (!row) return 'INVALID';
  if (row.used_at) return 'USED';
  if (row.revoked_at) return 'INVALID';
  if (new Date(row.expires_at) <= new Date()) return 'EXPIRED';
  if (row.user_status !== 'active') return 'INACTIVE';
  return 'VALID';
};

const TOKEN_SELECT = `
  SELECT t.id, t.user_id, t.expires_at, t.used_at, t.revoked_at,
         u.full_name, u.email, u.status AS user_status
    FROM password_reset_tokens t
    JOIN users u ON u.id = t.user_id
   WHERE t.token_hash = $1
`;

const findToken = async (token) => {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const result = await pool.query(TOKEN_SELECT, [hashToken(token)]);
  return result.rows[0] || null;
};

/**
 * Cambia la contraseña usando el token (una sola vez). Todo en una transacción
 * con bloqueo de la fila del token para que dos envíos simultáneos no lo usen dos veces.
 * @returns {{ state: string, user?: object }}
 */
const resetPassword = async (token, newPassword) => {
  if (!token || typeof token !== 'string' || token.length > 200) return { state: 'INVALID' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(`${TOKEN_SELECT} FOR UPDATE OF t`, [hashToken(token)]);
    const row = result.rows[0];
    const state = getTokenState(row);
    if (state !== 'VALID') {
      await client.query('ROLLBACK');
      return { state };
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await client.query(`
      UPDATE users
         SET password = $1,
             failed_login_attempts = 0,
             locked_until = NULL,
             user_id_modification = $2,
             date_time_modification = NOW()
       WHERE id = $2
    `, [hashed, row.user_id]);
    // Si es un cliente, guarda la copia cifrada que se envía en el acceso a la App
    await passwordVault.rememberQuietly(client, {
      userId: row.user_id,
      plain: newPassword,
      actorId: row.user_id,
      source: passwordVault.SOURCES.RESTABLECIMIENTO
    });
    await client.query('UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
    await client.query(`
      UPDATE password_reset_tokens SET revoked_at = NOW()
       WHERE user_id = $1 AND id <> $2 AND used_at IS NULL AND revoked_at IS NULL
    `, [row.user_id, row.id]);
    await client.query('COMMIT');
    return { state: 'VALID', user: { id: row.user_id, full_name: row.full_name, email: row.email } };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** Mensaje de error de la nueva contraseña o null si es válida. */
const validateNewPassword = (password, confirmation) => {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_LENGTH) {
    return `La contraseña no debe exceder ${MAX_PASSWORD_LENGTH} caracteres`;
  }
  if (password.trim() !== password) return 'La contraseña no puede empezar ni terminar con espacios';
  if (password !== confirmation) return 'Las contraseñas no coinciden';
  return null;
};

module.exports = {
  TOKEN_TTL_MINUTES,
  RESEND_COOLDOWN_SECONDS,
  MAX_REQUESTS_PER_HOUR,
  MIN_PASSWORD_LENGTH,
  ensureSchema,
  findUserByEmail,
  getRecentRequests,
  createToken,
  revokeOthers,
  deleteToken,
  findToken,
  getTokenState,
  resetPassword,
  validateNewPassword
};
