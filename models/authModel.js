const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');

/**
 * Configuración de seguridad para bloqueo de cuentas
 */
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MINUTES = 15;

/**
 * Buscar usuario por email con su rol y permisos
 * @param {string} email - Email del usuario
 * @returns {Promise<Object|null>} Usuario con sus datos, rol y permisos
 */
const findUserByEmail = async (email) => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.password,
      u.role_id,
      u.birth_date,
      u.status,
      u.failed_login_attempts,
      u.locked_until,
      r.name AS role_name,
      r.code AS role_code,
      COALESCE(
        json_agg(
          DISTINCT jsonb_build_object(
            'id', p.id,
            'code', p.code,
            'name', p.name,
            'module', p.module,
            'description', p.description,
            'can_create', rp.can_create,
            'can_read', rp.can_read,
            'can_update', rp.can_update,
            'can_delete', rp.can_delete
          )
        ) FILTER (WHERE p.id IS NOT NULL),
        '[]'
      ) AS permissions
    FROM users u
    JOIN roles r ON u.role_id = r.id
    LEFT JOIN roles_permissions rp ON r.id = rp.role_id AND rp.status = 'active'
    LEFT JOIN permissions p ON rp.permission_id = p.id AND p.status = 'active'
    WHERE u.email = $1
      AND u.status = 'active'
    GROUP BY u.id, u.full_name, u.email, u.phone, u.password, u.role_id,
             u.birth_date, u.status, u.failed_login_attempts, u.locked_until,
             r.name, r.code
  `;

  const result = await pool.query(query, [email]);
  return result.rows.length > 0 ? result.rows[0] : null;
};

/**
 * Verificar si la cuenta está bloqueada
 * @param {Object} user - Usuario con campo locked_until
 * @returns {Object} { isLocked: boolean, remainingMinutes: number }
 */
const checkAccountLock = (user) => {
  if (!user.locked_until) {
    return { isLocked: false, remainingMinutes: 0 };
  }

  const now = new Date();
  const lockUntil = new Date(user.locked_until);

  if (now < lockUntil) {
    const remainingMs = lockUntil - now;
    const remainingMinutes = Math.ceil(remainingMs / (1000 * 60));
    return { isLocked: true, remainingMinutes };
  }

  return { isLocked: false, remainingMinutes: 0 };
};

/**
 * Actualizar ultimo login del usuario y resetear intentos fallidos.
 * También guarda el primer ingreso (first_login_at): para un cliente es la
 * activación de su cuenta en la App (columna "Estado de App").
 * @param {number} userId - ID del usuario
 * @returns {Promise<{ firstLogin: boolean }>} firstLogin = es su primer ingreso
 */
const updateLastLogin = async (userId) => {
  // El CTE lee el valor anterior a la actualización
  const query = `
    WITH prev AS (SELECT first_login_at FROM users WHERE id = $1)
    UPDATE users
    SET last_login = NOW(),
        failed_login_attempts = 0,
        locked_until = NULL,
        first_login_at = COALESCE(first_login_at, NOW())
    WHERE id = $1
    RETURNING (SELECT first_login_at FROM prev) IS NULL AS first_login
  `;
  const result = await pool.query(query, [userId]);
  return { firstLogin: Boolean(result.rows[0]?.first_login) };
};

/**
 * Incrementar intentos fallidos de login y bloquear si excede el límite
 * @param {string} email - Email del usuario
 * @returns {Promise<Object>} { attempts: number, isLocked: boolean }
 */
const incrementFailedAttempts = async (email) => {
  // Primero obtenemos los intentos actuales
  const selectQuery = `
    SELECT failed_login_attempts
    FROM users
    WHERE email = $1
  `;
  const selectResult = await pool.query(selectQuery, [email]);

  if (selectResult.rows.length === 0) {
    return { attempts: 0, isLocked: false };
  }

  const currentAttempts = selectResult.rows[0].failed_login_attempts || 0;
  const newAttempts = currentAttempts + 1;
  const shouldLock = newAttempts >= MAX_FAILED_ATTEMPTS;

  // Actualizamos los intentos y bloqueamos si es necesario
  const updateQuery = shouldLock
    ? `
      UPDATE users
      SET failed_login_attempts = $2,
          locked_until = NOW() + INTERVAL '${LOCK_DURATION_MINUTES} minutes'
      WHERE email = $1
    `
    : `
      UPDATE users
      SET failed_login_attempts = $2
      WHERE email = $1
    `;

  await pool.query(updateQuery, [email, newAttempts]);

  return {
    attempts: newAttempts,
    isLocked: shouldLock,
    maxAttempts: MAX_FAILED_ATTEMPTS,
    lockDurationMinutes: LOCK_DURATION_MINUTES
  };
};

/**
 * Desbloquear cuenta de usuario (uso administrativo)
 * @param {string} email - Email del usuario
 */
const unlockAccount = async (email) => {
  const query = `
    UPDATE users
    SET failed_login_attempts = 0,
        locked_until = NULL
    WHERE email = $1
  `;
  await pool.query(query, [email]);
};

/**
 * Registrar nuevo cliente (registro público)
 * @param {Object} userData - Datos del usuario
 * @param {Object} customerData - Datos del cliente
 * @returns {Promise<Object>} Cliente creado
 */
const registerCustomer = async (userData, customerData) => {
  const bcrypt = require('bcrypt');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar si el email ya existe
    const checkEmail = await client.query(
      'SELECT id FROM users WHERE email = $1',
      [userData.email.toLowerCase()]
    );
    if (checkEmail.rows.length > 0) {
      throw new Error('EMAIL_EXISTS');
    }

    // Obtener el rol CLIENTE
    const roleQuery = `SELECT id FROM roles WHERE code = 'CLIENTE' LIMIT 1`;
    const roleResult = await client.query(roleQuery);
    if (!roleResult.rows[0]) {
      throw new Error('ROL_NOT_FOUND');
    }
    const clienteRoleId = roleResult.rows[0].id;

    // Hash de la contraseña
    const hashedPassword = await bcrypt.hash(userData.password, 10);

    // Crear usuario
    const userQuery = `
      INSERT INTO users (
        full_name, email, phone, password, role_id,
        birth_date, status
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active')
      RETURNING id
    `;
    const userResult = await client.query(userQuery, [
      userData.full_name,
      userData.email.toLowerCase(),
      userData.phone || null,
      hashedPassword,
      clienteRoleId,
      userData.birth_date || null
    ]);

    const newUserId = userResult.rows[0].id;

    // Crear perfil de cliente con código de referido temporal
    // Generamos un código temporal único para evitar violación de NOT NULL
    const tempReferralCode = `TEMP-${Date.now()}`;

    const customerQuery = `
      INSERT INTO customers (
        user_id, dni, customer_type, address, district, reference,
        latitude, longitude, loyalty_level, credit_limit, referrer_id,
        referral_code, status, registration_role, date_time_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'BRONCE', 0, $9, $10, 'active', 'CLIENTE', NOW())
      RETURNING id
    `;
    const customerResult = await client.query(customerQuery, [
      newUserId,
      customerData.dni || null,
      customerData.customer_type || 'PERSONA_NATURAL',
      customerData.address,
      customerData.district || null,
      customerData.reference || null,
      customerData.latitude || null,
      customerData.longitude || null,
      customerData.referrer_id || null,
      tempReferralCode
    ]);

    const newCustomerId = customerResult.rows[0].id;

    // Generar código de referido definitivo usando el ID (formato: ALO-00001)
    const referralCode = `ALO-${String(newCustomerId).padStart(5, '0')}`;

    // Actualizar el cliente con el código de referido definitivo
    await client.query(
      'UPDATE customers SET referral_code = $1 WHERE id = $2',
      [referralCode, newCustomerId]
    );

    // Historial: auto-registro del cliente desde la app
    await customerHistoryModel.log(client, {
      customerId: newCustomerId,
      action: customerHistoryModel.ACTIONS.CREACION,
      actor: { id: null, role_code: 'CLIENTE' },
      source: customerHistoryModel.SOURCES.PORTAL
    });

    // Si tiene referidor, incrementar contador
    if (customerData.referrer_id) {
      await client.query(`
        UPDATE customers
        SET active_referrals_count = active_referrals_count + 1
        WHERE id = $1
      `, [customerData.referrer_id]);
    }

    await client.query('COMMIT');

    return {
      id: newCustomerId,
      user_id: newUserId,
      referral_code: referralCode,
      full_name: userData.full_name,
      email: userData.email.toLowerCase(),
      phone: userData.phone
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Buscar cliente por código de referido (para validación en registro)
 * @param {string} code - Código de referido
 * @returns {Promise<Object|null>}
 */
const findCustomerByReferralCode = async (code) => {
  const query = `
    SELECT
      c.id,
      c.referral_code,
      c.status,
      u.full_name
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.referral_code = $1 AND c.status = 'active'
  `;
  const result = await pool.query(query, [code.toUpperCase()]);
  return result.rows[0] || null;
};

module.exports = {
  findUserByEmail,
  checkAccountLock,
  updateLastLogin,
  incrementFailedAttempts,
  unlockAccount,
  registerCustomer,
  findCustomerByReferralCode,
  MAX_FAILED_ATTEMPTS,
  LOCK_DURATION_MINUTES
};
