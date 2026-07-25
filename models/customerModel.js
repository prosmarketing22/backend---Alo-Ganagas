const pool = require('../config/db');
const bcrypt = require('bcrypt');

/**
 * Obtener todos los clientes con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, customer_type, loyalty_level, status, search, has_debt, follow_up }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      c.id,
      c.user_id,
      c.dni,
      c.referral_code,
      c.customer_type,
      c.address,
      c.district,
      c.reference,
      c.latitude,
      c.longitude,
      c.ganagas_balance,
      c.loyalty_level,
      c.credit_limit,
      c.pending_debt,
      c.referrer_id,
      c.first_purchase_date,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      c.maintenance_purchase_count,
      c.can_request_maintenance,
      c.last_maintenance_date,
      c.status,
      c.date_time_registration,
      u.full_name,
      u.email,
      u.phone,
      u.birth_date,
      ref_u.full_name as referrer_name,
      ref.referral_code as referrer_code,
      lp.last_purchase_date
    FROM customers c
    JOIN users u ON c.user_id = u.id
    LEFT JOIN customers ref ON c.referrer_id = ref.id
    LEFT JOIN users ref_u ON ref.user_id = ref_u.id
    LEFT JOIN (
      SELECT customer_id, MAX(order_datetime) AS last_purchase_date
      FROM orders
      WHERE order_status NOT IN ('CANCELADO', 'DELETED') AND status = 1
      GROUP BY customer_id
    ) lp ON lp.customer_id = c.id
    WHERE c.status != 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (customer_type) {
    query += ` AND c.customer_type = $${paramIndex++}`;
    params.push(customer_type);
  }

  if (loyalty_level) {
    query += ` AND c.loyalty_level = $${paramIndex++}`;
    params.push(loyalty_level);
  }

  if (status) {
    query += ` AND c.status = $${paramIndex++}`;
    params.push(status);
  }

  if (has_debt === 'true') {
    query += ` AND c.pending_debt > 0`;
  }

  // Filtro de seguimiento (informativo): compara la ultima compra —o el registro
  // si nunca compro— contra los 30 dias. Debe coincidir con INACTIVITY_DAYS del frontend.
  const followUpRef = `COALESCE(lp.last_purchase_date, c.date_time_registration)`;
  if (follow_up === 'stale') {
    query += ` AND ${followUpRef} < NOW() - INTERVAL '30 days'`;
  } else if (follow_up === 'ok') {
    query += ` AND ${followUpRef} >= NOW() - INTERVAL '30 days'`;
  }

  if (search) {
    query += ` AND (u.full_name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex} OR c.dni ILIKE $${paramIndex} OR u.phone ILIKE $${paramIndex} OR c.address ILIKE $${paramIndex} OR c.district ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY u.full_name ASC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener lista de clientes para selects
 * @param {Object} filters - Filtros opcionales
 * @param {boolean} filters.with_credit_only - Si es true, solo retorna clientes con credit_limit > 0
 */
const getList = async (filters = {}) => {
  let whereClause = `WHERE c.status = 'active'`;

  if (filters.with_credit_only) {
    whereClause += ` AND c.credit_limit > 0`;
  }

  const query = `
    SELECT
      c.id,
      c.dni,
      c.referral_code,
      c.customer_type,
      c.address,
      c.district,
      c.reference,
      c.ganagas_balance,
      c.loyalty_level,
      c.credit_limit,
      c.pending_debt,
      u.full_name,
      u.phone,
      u.email
    FROM customers c
    JOIN users u ON c.user_id = u.id
    ${whereClause}
    ORDER BY u.full_name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener cliente por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      c.id,
      c.user_id,
      c.dni,
      c.referral_code,
      c.customer_type,
      c.address,
      c.district,
      c.reference,
      c.latitude,
      c.longitude,
      c.ganagas_balance,
      c.loyalty_level,
      c.credit_limit,
      c.pending_debt,
      c.referrer_id,
      c.first_purchase_date,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      c.maintenance_purchase_count,
      c.can_request_maintenance,
      c.last_maintenance_date,
      c.status,
      c.date_time_registration,
      u.full_name,
      u.email,
      u.phone,
      u.birth_date,
      ref_u.full_name as referrer_name,
      ref.referral_code as referrer_code,
      (SELECT COUNT(*) FROM customers WHERE referrer_id = c.id AND status = 'active') as total_referrals
    FROM customers c
    JOIN users u ON c.user_id = u.id
    LEFT JOIN customers ref ON c.referrer_id = ref.id
    LEFT JOIN users ref_u ON ref.user_id = ref_u.id
    WHERE c.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener cliente por user_id
 */
const getByUserId = async (userId) => {
  const query = `SELECT id FROM customers WHERE user_id = $1`;
  const result = await pool.query(query, [userId]);
  return result.rows[0] || null;
};

/**
 * Verificar si existe un email en la tabla users (no solo clientes)
 * Retorna información sobre si el email existe y si pertenece a un cliente
 */
const getByEmail = async (email) => {
  const query = `
    SELECT u.id as user_id, c.id as customer_id
    FROM users u
    LEFT JOIN customers c ON u.id = c.user_id
    WHERE u.email = $1 AND u.status != 'deleted'
  `;
  const result = await pool.query(query, [email.toLowerCase()]);
  return result.rows[0] || null;
};

/**
 * Obtener cliente por código de referido
 */
const getByReferralCode = async (referralCode) => {
  const query = `
    SELECT
      c.id,
      c.referral_code,
      c.dni,
      c.customer_type,
      c.status,
      u.full_name,
      u.phone
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.referral_code = $1 AND c.status = 'active'
  `;
  const result = await pool.query(query, [referralCode.toUpperCase()]);
  return result.rows[0] || null;
};

/**
 * Crear cliente (usuario + perfil cliente)
 */
const create = async (userData, customerData, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener el rol CLIENTE
    const roleQuery = `SELECT id FROM roles WHERE code = 'CLIENTE' LIMIT 1`;
    const roleResult = await client.query(roleQuery);
    if (!roleResult.rows[0]) {
      throw new Error('Rol CLIENTE no encontrado');
    }
    const clienteRoleId = roleResult.rows[0].id;

    // Hash de la contraseña
    const hashedPassword = await bcrypt.hash(userData.password, 10);

    // Crear usuario
    const userQuery = `
      INSERT INTO users (
        full_name, email, phone, password, role_id,
        birth_date, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
      RETURNING id
    `;
    const userResult = await client.query(userQuery, [
      userData.full_name,
      userData.email.toLowerCase(),
      userData.phone || null,
      hashedPassword,
      clienteRoleId,
      userData.birth_date || null,
      userId
    ]);

    const newUserId = userResult.rows[0].id;

    // Crear perfil de cliente
    const customerQuery = `
      INSERT INTO customers (
        user_id, dni, customer_type, address, district, reference,
        latitude, longitude, loyalty_level, credit_limit, referrer_id,
        status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', $12)
      RETURNING *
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
      customerData.loyalty_level || 'BRONCE',
      customerData.credit_limit || 0,
      customerData.referrer_id || null,
      userId
    ]);

    const newCustomerId = customerResult.rows[0].id;
    // El trigger genera el referral_code automaticamente (BEFORE INSERT)
    // El RETURNING * incluye el codigo generado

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
      ...customerResult.rows[0],
      full_name: userData.full_name,
      email: userData.email,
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
 * Actualizar cliente
 */
const update = async (id, userData, customerData, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener el user_id del cliente
    const customerQuery = `SELECT user_id FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const customerUserId = customerResult.rows[0].user_id;

    // Actualizar datos del usuario
    const userFields = [];
    const userValues = [];
    let userParamIndex = 1;

    if (userData.full_name !== undefined) {
      userFields.push(`full_name = $${userParamIndex++}`);
      userValues.push(userData.full_name);
    }
    if (userData.email !== undefined) {
      userFields.push(`email = $${userParamIndex++}`);
      userValues.push(userData.email.toLowerCase());
    }
    if (userData.phone !== undefined) {
      userFields.push(`phone = $${userParamIndex++}`);
      userValues.push(userData.phone);
    }
    if (userData.birth_date !== undefined) {
      userFields.push(`birth_date = $${userParamIndex++}`);
      // Convertir cadena vacía a null para campo de fecha
      userValues.push(userData.birth_date === '' ? null : userData.birth_date);
    }
    if (userData.password) {
      const hashedPassword = await bcrypt.hash(userData.password, 10);
      userFields.push(`password = $${userParamIndex++}`);
      userValues.push(hashedPassword);
    }

    if (userFields.length > 0) {
      userFields.push(`user_id_modification = $${userParamIndex++}`);
      userValues.push(userId);
      userFields.push(`date_time_modification = NOW()`);
      userValues.push(customerUserId);

      const userUpdateQuery = `
        UPDATE users
        SET ${userFields.join(', ')}
        WHERE id = $${userParamIndex}
      `;
      await client.query(userUpdateQuery, userValues);
    }

    // Actualizar datos del cliente
    const custFields = [];
    const custValues = [];
    let custParamIndex = 1;

    if (customerData.dni !== undefined) {
      custFields.push(`dni = $${custParamIndex++}`);
      custValues.push(customerData.dni);
    }
    if (customerData.customer_type !== undefined) {
      custFields.push(`customer_type = $${custParamIndex++}`);
      custValues.push(customerData.customer_type);
    }
    if (customerData.address !== undefined) {
      custFields.push(`address = $${custParamIndex++}`);
      custValues.push(customerData.address);
    }
    if (customerData.district !== undefined) {
      custFields.push(`district = $${custParamIndex++}`);
      custValues.push(customerData.district);
    }
    if (customerData.reference !== undefined) {
      custFields.push(`reference = $${custParamIndex++}`);
      custValues.push(customerData.reference);
    }
    if (customerData.latitude !== undefined) {
      custFields.push(`latitude = $${custParamIndex++}`);
      // Convertir cadena vacia a null para campo numerico
      custValues.push(customerData.latitude === '' ? null : customerData.latitude);
    }
    if (customerData.longitude !== undefined) {
      custFields.push(`longitude = $${custParamIndex++}`);
      // Convertir cadena vacia a null para campo numerico
      custValues.push(customerData.longitude === '' ? null : customerData.longitude);
    }
    if (customerData.credit_limit !== undefined) {
      custFields.push(`credit_limit = $${custParamIndex++}`);
      // Convertir cadena vacia a null para campo numerico
      custValues.push(customerData.credit_limit === '' ? null : customerData.credit_limit);
    }
    if (customerData.loyalty_level !== undefined) {
      custFields.push(`loyalty_level = $${custParamIndex++}`);
      custValues.push(customerData.loyalty_level);
    }
    if (customerData.status !== undefined) {
      custFields.push(`status = $${custParamIndex++}`);
      custValues.push(customerData.status);
    }

    custFields.push(`user_id_modification = $${custParamIndex++}`);
    custValues.push(userId);
    custFields.push(`date_time_modification = NOW()`);

    custValues.push(id);

    const custUpdateQuery = `
      UPDATE customers
      SET ${custFields.join(', ')}
      WHERE id = $${custParamIndex}
      RETURNING *
    `;
    const result = await client.query(custUpdateQuery, custValues);

    await client.query('COMMIT');

    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Inactivar cliente (cambiar estado a 'inactive')
 */
const deactivate = async (id, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener user_id del cliente
    const customerQuery = `SELECT user_id, referrer_id FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const { user_id: customerUserId, referrer_id } = customerResult.rows[0];

    // Inactivar usuario
    await client.query(`
      UPDATE users
      SET status = 'inactive',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [customerUserId, userId]);

    // Inactivar cliente
    await client.query(`
      UPDATE customers
      SET status = 'inactive',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId]);

    // Si tenía referidor, decrementar contador
    if (referrer_id) {
      await client.query(`
        UPDATE customers
        SET active_referrals_count = GREATEST(active_referrals_count - 1, 0)
        WHERE id = $1
      `, [referrer_id]);
    }

    await client.query('COMMIT');
    return { id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Reactivar cliente (cambiar estado a 'active')
 */
const activate = async (id, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener user_id del cliente
    const customerQuery = `SELECT user_id, referrer_id, status FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const { user_id: customerUserId, referrer_id, status } = customerResult.rows[0];

    // Validar que el cliente esté inactivo
    if (status !== 'inactive') {
      throw new Error('Solo se pueden reactivar clientes con estado inactive');
    }

    // Reactivar usuario
    await client.query(`
      UPDATE users
      SET status = 'active',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [customerUserId, userId]);

    // Reactivar cliente
    await client.query(`
      UPDATE customers
      SET status = 'active',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId]);

    // Si tiene referidor, incrementar contador
    if (referrer_id) {
      await client.query(`
        UPDATE customers
        SET active_referrals_count = active_referrals_count + 1
        WHERE id = $1
      `, [referrer_id]);
    }

    await client.query('COMMIT');
    return { id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Eliminar cliente definitivamente (cambiar estado a 'deleted')
 */
const remove = async (id, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener user_id del cliente
    const customerQuery = `SELECT user_id, referrer_id FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const { user_id: customerUserId, referrer_id } = customerResult.rows[0];

    // Marcar usuario como eliminado
    await client.query(`
      UPDATE users
      SET status = 'deleted',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [customerUserId, userId]);

    // Marcar cliente como eliminado
    await client.query(`
      UPDATE customers
      SET status = 'deleted',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId]);

    // Si tenía referidor, decrementar contador
    if (referrer_id) {
      await client.query(`
        UPDATE customers
        SET active_referrals_count = GREATEST(active_referrals_count - 1, 0)
        WHERE id = $1
      `, [referrer_id]);
    }

    await client.query('COMMIT');
    return { id };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Verificar si un cliente tiene préstamos pendientes
 */
const checkPendingLoans = async (customerId) => {
  const query = `
    SELECT
      cl.id,
      cl.product_id,
      cl.quantity,
      cl.quantity_returned,
      cl.debt_type,
      cl.loan_date,
      cl.status,
      p.name as product_name,
      p.code as product_code
    FROM customer_loans cl
    LEFT JOIN products p ON cl.product_id = p.id
    WHERE cl.customer_id = $1
      AND cl.status != 3
    ORDER BY cl.loan_date DESC
  `;
  const result = await pool.query(query, [customerId]);

  const hasPendingLoans = result.rows.length > 0;
  const totalPendingQuantity = result.rows.reduce((sum, loan) => {
    return sum + (loan.quantity - loan.quantity_returned);
  }, 0);

  return {
    hasPendingLoans,
    pendingLoansCount: result.rows.length,
    totalPendingQuantity,
    loans: result.rows
  };
};

/**
 * Obtener referidos de un cliente
 */
const getReferrals = async (customerId) => {
  const query = `
    SELECT
      c.id,
      c.dni,
      c.customer_type,
      c.ganagas_balance,
      c.loyalty_level,
      c.first_purchase_date,
      c.status,
      u.full_name,
      u.email,
      u.phone
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.referrer_id = $1
    ORDER BY c.date_time_registration DESC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

/**
 * Actualizar nivel de lealtad
 */
const updateLoyaltyLevel = async (id, level, userId) => {
  const query = `
    UPDATE customers
    SET loyalty_level = $2,
        user_id_modification = $3,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;
  const result = await pool.query(query, [id, level, userId]);
  return result.rows[0] || null;
};

/**
 * Actualizar saldo GANAGAS
 */
const updateGanagasBalance = async (id, amount, operation, userId) => {
  let query;
  if (operation === 'add') {
    query = `
      UPDATE customers
      SET ganagas_balance = ganagas_balance + $2,
          user_id_modification = $3,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING id, ganagas_balance
    `;
  } else {
    query = `
      UPDATE customers
      SET ganagas_balance = GREATEST(ganagas_balance - $2, 0),
          user_id_modification = $3,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING id, ganagas_balance
    `;
  }
  const result = await pool.query(query, [id, amount, userId]);
  return result.rows[0] || null;
};

/**
 * Incrementar contador de compras para mantenimiento
 */
const incrementMaintenanceCount = async (customerId, requiredPurchases = 12) => {
  const query = `
    UPDATE customers
    SET maintenance_purchase_count = maintenance_purchase_count + 1,
        can_request_maintenance = (maintenance_purchase_count + 1) >= $2
    WHERE id = $1
    RETURNING maintenance_purchase_count, can_request_maintenance
  `;
  const result = await pool.query(query, [customerId, requiredPurchases]);
  return result.rows[0] || null;
};

/**
 * Registrar primera compra y marcar fecha
 */
const registerFirstPurchase = async (customerId, userId) => {
  const query = `
    UPDATE customers
    SET first_purchase_date = NOW(),
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND first_purchase_date IS NULL
    RETURNING id, first_purchase_date
  `;
  const result = await pool.query(query, [customerId, userId]);
  return result.rows[0] || null;
};

/**
 * Obtener clientes con cumpleaños por mes
 * @param {number} month - Mes (1-12), si no se especifica usa el mes actual
 */
const getBirthdays = async (month = null) => {
  const targetMonth = month || new Date().getMonth() + 1;
  const query = `
    SELECT
      c.id,
      c.ganagas_balance,
      c.customer_type,
      c.loyalty_level,
      c.address,
      c.district,
      u.full_name,
      u.phone,
      u.email,
      u.birth_date,
      EXTRACT(DAY FROM u.birth_date) as day
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.status = 'active'
      AND u.birth_date IS NOT NULL
      AND EXTRACT(MONTH FROM u.birth_date) = $1
    ORDER BY EXTRACT(DAY FROM u.birth_date) ASC
  `;
  const result = await pool.query(query, [targetMonth]);
  return result.rows;
};

module.exports = {
  getAll,
  getList,
  getById,
  getByUserId,
  getByEmail,
  getByReferralCode,
  create,
  update,
  deactivate,
  activate,
  remove,
  checkPendingLoans,
  getReferrals,
  updateLoyaltyLevel,
  updateGanagasBalance,
  incrementMaintenanceCount,
  registerFirstPurchase,
  getBirthdays
};
