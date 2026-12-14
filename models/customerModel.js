const pool = require('../config/db');
const bcrypt = require('bcrypt');
const customerHistoryModel = require('./customerHistoryModel');
const { OVERDUE_DEBT_JOIN } = require('./customerCreditModel');
const {
  DEFAULT_PAYMENT_BEHAVIOR,
  DEFAULT_CREDIT_DAYS,
  getPaymentCondition
} = require('../utils/customerConstants');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');
const { APP_ACCESS_JOINS, APP_ACCESS_COLUMNS, APP_STATUS_SQL, APP_STATUSES } = require('./appAccessSql');
const passwordVault = require('./customerPasswordVault');

const { ACTIONS, SOURCES } = customerHistoryModel;

/** Datos del cliente donde busca la búsqueda universal (teléfono también solo con dígitos) */
const CUSTOMER_SEARCH_HAYSTACK_SQL = searchHaystackSql(customerSearchColumns('u', 'c'));

/** Día de registro en hora de Lima (para filtros por rango de fechas) */
const REGISTRATION_DAY_SQL = `(c.date_time_registration AT TIME ZONE 'America/Lima')::date`;

const SORT_OPTIONS = {
  name: 'u.full_name ASC',
  registered_desc: 'c.date_time_registration DESC NULLS LAST, c.id DESC',
  registered_asc: 'c.date_time_registration ASC NULLS LAST, c.id ASC',
  debt_desc: 'c.pending_debt DESC, u.full_name ASC'
};

/**
 * Condiciones WHERE del listado de clientes (compartidas por datos y conteo).
 */
const buildListFilters = (filters) => {
  const {
    customer_type, loyalty_level, status, search, has_debt, follow_up,
    payment_behavior, payment_condition, registered_by, date_from, date_to, app_status
  } = filters;
  const conditions = [`c.status != 'deleted'`];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    conditions.push(sql.replace('?', `$${params.length}`));
  };

  if (customer_type) add('c.customer_type = ?', customer_type);
  if (loyalty_level) add('c.loyalty_level = ?', loyalty_level);
  if (status) add('c.status = ?', status);
  if (payment_behavior) add('c.payment_behavior = ?', payment_behavior);
  if (has_debt === 'true') conditions.push('c.pending_debt > 0');
  // Estado de acceso a la App (Sin enviar / Acceso enviado / Cuenta activada / Error de envío)
  if (app_status && APP_STATUSES.includes(app_status)) add(`${APP_STATUS_SQL} = ?`, app_status);
  if (payment_condition === 'CREDITO') conditions.push('c.credit_limit > 0');
  if (payment_condition === 'CONTADO') conditions.push('c.credit_limit <= 0');

  // Registrado por: id de usuario, o 'self' = auto-registro desde la app del cliente
  if (registered_by === 'self') {
    conditions.push('c.user_id_registration IS NULL');
  } else if (registered_by && /^\d+$/.test(String(registered_by))) {
    add('c.user_id_registration = ?', parseInt(registered_by, 10));
  }

  if (date_from) add(`${REGISTRATION_DAY_SQL} >= ?::date`, date_from);
  if (date_to) add(`${REGISTRATION_DAY_SQL} <= ?::date`, date_to);

  // Filtro de seguimiento (informativo): compara la ultima compra —o el registro
  // si nunca compro— contra los 30 dias. Debe coincidir con INACTIVITY_DAYS del frontend.
  const followUpRef = `COALESCE(lp.last_purchase_date, c.date_time_registration)`;
  if (follow_up === 'stale') conditions.push(`${followUpRef} < NOW() - INTERVAL '30 days'`);
  if (follow_up === 'ok') conditions.push(`${followUpRef} >= NOW() - INTERVAL '30 days'`);

  // Búsqueda universal: sin tildes ni mayúsculas ("maria" = "María") y cada
  // palabra en cualquier campo y en cualquier orden ("esquivel maria").
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  conditions.push(...searchConditions(search, addParam, CUSTOMER_SEARCH_HAYSTACK_SQL));

  return { where: `WHERE ${conditions.join(' AND ')}`, params };
};

const LIST_FROM = `
  FROM customers c
  JOIN users u ON c.user_id = u.id
  LEFT JOIN users reg_u ON reg_u.id = c.user_id_registration
  LEFT JOIN customers ref ON c.referrer_id = ref.id
  LEFT JOIN users ref_u ON ref.user_id = ref_u.id
  LEFT JOIN (
    SELECT customer_id, MAX(order_datetime) AS last_purchase_date
    FROM orders
    WHERE order_status NOT IN ('CANCELADO', 'DELETED') AND status = 1
    GROUP BY customer_id
  ) lp ON lp.customer_id = c.id
  ${APP_ACCESS_JOINS}
`;

/**
 * Obtener todos los clientes con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, sort = 'name', ...filters }) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 200);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const offset = (safePage - 1) * safeLimit;
  const { where, params } = buildListFilters(filters);
  const orderBy = SORT_OPTIONS[sort] || SORT_OPTIONS.name;

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total ${LIST_FROM} ${where}`, params);
  const total = countResult.rows[0].total;

  const result = await pool.query(`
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
      c.credit_days,
      c.pending_debt,
      c.payment_behavior,
      c.risk_source,
      c.risk_since,
      c.risk_reason,
      CASE WHEN c.credit_limit > 0 THEN 'CREDITO' ELSE 'CONTADO' END AS payment_condition,
      od.overdue_debt,
      c.referrer_id,
      c.first_purchase_date,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      c.maintenance_purchase_count,
      c.can_request_maintenance,
      c.last_maintenance_date,
      c.status,
      c.date_time_registration,
      c.user_id_registration,
      c.registration_role,
      reg_u.full_name AS registered_by_name,
      u.full_name,
      u.email,
      u.phone,
      to_char(u.birth_date, 'YYYY-MM-DD') AS birth_date,
      ref_u.full_name as referrer_name,
      ref.referral_code as referrer_code,
      lp.last_purchase_date,
      ${APP_ACCESS_COLUMNS}
    ${LIST_FROM}
    ${OVERDUE_DEBT_JOIN}
    ${where}
    ORDER BY ${orderBy}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `, [...params, safeLimit, offset]);

  return {
    data: result.rows,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit)
    }
  };
};

/**
 * Indicadores del módulo de clientes (excluye eliminados).
 */
const getStats = async () => {
  const result = await pool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'active')::int AS active,
      COUNT(*) FILTER (WHERE status = 'inactive')::int AS inactive,
      COUNT(*) FILTER (WHERE payment_behavior = 'PUNTUAL')::int AS puntual,
      COUNT(*) FILTER (WHERE payment_behavior = 'DEMORA')::int AS demora,
      COUNT(*) FILTER (WHERE payment_behavior = 'RIESGO')::int AS riesgo,
      COUNT(*) FILTER (WHERE credit_limit > 0)::int AS with_credit,
      COALESCE(SUM(pending_debt), 0) AS total_debt
    FROM customers
    WHERE status != 'deleted'
  `);
  return result.rows[0];
};

/**
 * Usuarios que registraron clientes y cuántos registró cada uno
 * (opcionalmente dentro de un rango de fechas de registro).
 */
const getRegistrars = async ({ date_from, date_to } = {}) => {
  const conditions = [`c.status != 'deleted'`];
  const params = [];
  if (date_from) {
    params.push(date_from);
    conditions.push(`${REGISTRATION_DAY_SQL} >= $${params.length}::date`);
  }
  if (date_to) {
    params.push(date_to);
    conditions.push(`${REGISTRATION_DAY_SQL} <= $${params.length}::date`);
  }

  const result = await pool.query(`
    SELECT
      c.user_id_registration AS user_id,
      COALESCE(u.full_name, 'Auto-registro (app del cliente)') AS full_name,
      COALESCE(r.code, 'CLIENTE') AS role_code,
      COUNT(*)::int AS customers_count
    FROM customers c
    LEFT JOIN users u ON u.id = c.user_id_registration
    LEFT JOIN roles r ON r.id = u.role_id
    WHERE ${conditions.join(' AND ')}
    GROUP BY c.user_id_registration, u.full_name, r.code
    ORDER BY customers_count DESC, full_name ASC
  `, params);

  return result.rows;
};

/**
 * Estado auditable de un cliente (valores comparables con lo que llega al editar).
 */
const getAuditSnapshot = async (db, id, { lock = false } = {}) => {
  const result = await db.query(`
    SELECT
      c.id, c.user_id, c.dni, c.customer_type, c.address, c.district, c.reference,
      c.latitude, c.longitude, c.loyalty_level, c.credit_limit, c.credit_days,
      c.payment_behavior, c.status,
      u.full_name, u.email, u.phone, to_char(u.birth_date, 'YYYY-MM-DD') AS birth_date
    FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE c.id = $1
    ${lock ? 'FOR UPDATE OF c' : ''}
  `, [id]);
  const row = result.rows[0];
  if (!row) return null;
  return {
    ...row,
    payment_condition: getPaymentCondition(row.credit_limit),
    location: customerHistoryModel.describeLocation(row.latitude, row.longitude)
  };
};

/**
 * Obtener lista de clientes para selects
 * @param {Object} filters - Filtros opcionales
 * @param {boolean} filters.with_credit_only - Si es true, solo retorna clientes con credit_limit > 0
 */
const getList = async (filters = {}) => {
  // include_inactive: lista también los clientes dados de baja (consultas de historial)
  let whereClause = filters.include_inactive ? `WHERE 1 = 1` : `WHERE c.status = 'active'`;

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
      c.status,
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
      c.credit_days,
      c.pending_debt,
      c.payment_behavior,
      c.risk_source,
      c.risk_since,
      c.risk_reason,
      CASE WHEN c.credit_limit > 0 THEN 'CREDITO' ELSE 'CONTADO' END AS payment_condition,
      od.overdue_debt,
      c.referrer_id,
      c.first_purchase_date,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      c.maintenance_purchase_count,
      c.can_request_maintenance,
      c.last_maintenance_date,
      c.status,
      c.date_time_registration,
      c.user_id_registration,
      c.registration_role,
      reg_u.full_name AS registered_by_name,
      u.full_name,
      u.email,
      u.phone,
      to_char(u.birth_date, 'YYYY-MM-DD') AS birth_date,
      ref_u.full_name as referrer_name,
      ref.referral_code as referrer_code,
      (SELECT COUNT(*) FROM customers WHERE referrer_id = c.id AND status = 'active') as total_referrals
    FROM customers c
    JOIN users u ON c.user_id = u.id
    LEFT JOIN users reg_u ON reg_u.id = c.user_id_registration
    LEFT JOIN customers ref ON c.referrer_id = ref.id
    LEFT JOIN users ref_u ON ref.user_id = ref_u.id
    ${OVERDUE_DEBT_JOIN}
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
 * Crear cliente (usuario + perfil cliente).
 * Quién registró, con qué rol y cuándo se guardan automáticamente
 * (user_id_registration, registration_role, date_time_registration) y no se editan.
 * @param {Object} actor - usuario autenticado { id, role_code }
 */
const create = async (userData, customerData, actor) => {
  const userId = actor?.id || null;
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
    const creditLimit = parseFloat(customerData.credit_limit) || 0;
    const customerQuery = `
      INSERT INTO customers (
        user_id, dni, customer_type, address, district, reference,
        latitude, longitude, loyalty_level, credit_limit, credit_days,
        payment_behavior, referrer_id, status, user_id_registration,
        registration_role, date_time_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'active', $14, $15, NOW())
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
      creditLimit,
      creditLimit > 0 ? (parseInt(customerData.credit_days, 10) || DEFAULT_CREDIT_DAYS) : 0,
      customerData.payment_behavior || DEFAULT_PAYMENT_BEHAVIOR,
      customerData.referrer_id || null,
      userId,
      actor?.role_code || null
    ]);

    const newCustomerId = customerResult.rows[0].id;
    // Copia cifrada de la contraseña: se envía en el acceso a la App por WhatsApp
    await passwordVault.rememberQuietly(client, {
      customerId: newCustomerId,
      plain: userData.password,
      actorId: userId,
      source: passwordVault.SOURCES.CREACION
    });
    // El trigger genera el referral_code automaticamente (BEFORE INSERT)
    // El RETURNING * incluye el codigo generado

    await customerHistoryModel.log(client, {
      customerId: newCustomerId,
      action: ACTIONS.CREACION,
      actor,
      source: SOURCES.CLIENTES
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
 * Actualizar cliente.
 * Compara el estado anterior con el nuevo y registra en el historial cada
 * campo modificado (valor anterior → nuevo), quién lo hizo y cuándo.
 * @param {Object} actor - usuario autenticado { id, role_code }
 * @param {Object} options.source - módulo desde el que se edita (historial)
 */
const update = async (id, userData, customerData, actor, { source = SOURCES.CLIENTES } = {}) => {
  const userId = actor?.id || null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const before = await getAuditSnapshot(client, id, { lock: true });
    if (!before) {
      throw new Error('Cliente no encontrado');
    }

    // Actualizar datos del usuario
    const userFields = [];
    const userValues = [];
    const setUser = (column, value) => {
      userValues.push(value);
      userFields.push(`${column} = $${userValues.length}`);
    };

    if (userData.full_name !== undefined) setUser('full_name', userData.full_name);
    if (userData.email !== undefined) setUser('email', userData.email.toLowerCase());
    if (userData.phone !== undefined) setUser('phone', userData.phone);
    // Cadena vacía = sin fecha
    if (userData.birth_date !== undefined) setUser('birth_date', userData.birth_date === '' ? null : userData.birth_date);
    if (userData.password) setUser('password', await bcrypt.hash(userData.password, 10));

    if (userFields.length > 0) {
      setUser('user_id_modification', userId);
      userValues.push(before.user_id);
      await client.query(
        `UPDATE users SET ${userFields.join(', ')}, date_time_modification = NOW() WHERE id = $${userValues.length}`,
        userValues
      );
    }
    if (userData.password) {
      await passwordVault.rememberQuietly(client, {
        customerId: id,
        plain: userData.password,
        actorId: userId,
        source: passwordVault.SOURCES.EDICION
      });
    }

    // Actualizar datos del cliente
    const custFields = [];
    const custValues = [];
    const setCustomer = (column, value) => {
      custValues.push(value);
      custFields.push(`${column} = $${custValues.length}`);
    };
    // Cadena vacía = sin valor en campos numéricos
    const emptyToNull = (value) => (value === '' ? null : value);

    if (customerData.dni !== undefined) setCustomer('dni', customerData.dni);
    if (customerData.customer_type !== undefined) setCustomer('customer_type', customerData.customer_type);
    if (customerData.address !== undefined) setCustomer('address', customerData.address);
    if (customerData.district !== undefined) setCustomer('district', customerData.district);
    if (customerData.reference !== undefined) setCustomer('reference', customerData.reference);
    if (customerData.latitude !== undefined) setCustomer('latitude', emptyToNull(customerData.latitude));
    if (customerData.longitude !== undefined) setCustomer('longitude', emptyToNull(customerData.longitude));
    if (customerData.loyalty_level !== undefined) setCustomer('loyalty_level', customerData.loyalty_level);
    if (customerData.payment_behavior !== undefined) setCustomer('payment_behavior', customerData.payment_behavior);
    if (customerData.status !== undefined) setCustomer('status', customerData.status);

    // Condición de pago: sin límite = contado (los días de crédito no aplican)
    const nextCreditLimit = customerData.credit_limit !== undefined
      ? (parseFloat(customerData.credit_limit) || 0)
      : (parseFloat(before.credit_limit) || 0);
    if (customerData.credit_limit !== undefined) setCustomer('credit_limit', nextCreditLimit);
    // Un cliente a crédito siempre tiene días autorizados (por defecto DEFAULT_CREDIT_DAYS)
    if (nextCreditLimit <= 0) {
      setCustomer('credit_days', 0);
    } else if (customerData.credit_days !== undefined) {
      setCustomer('credit_days', parseInt(customerData.credit_days, 10) || DEFAULT_CREDIT_DAYS);
    } else if (!(before.credit_days > 0)) {
      setCustomer('credit_days', DEFAULT_CREDIT_DAYS);
    }

    setCustomer('user_id_modification', userId);
    custValues.push(id);
    const result = await client.query(
      `UPDATE customers SET ${custFields.join(', ')}, date_time_modification = NOW()
       WHERE id = $${custValues.length}
       RETURNING *`,
      custValues
    );

    // Historial: solo lo que realmente cambió
    const after = await getAuditSnapshot(client, id);
    const changes = customerHistoryModel.diff(before, after);
    if (userData.password) {
      changes.push({ field: 'password', label: 'Contraseña', from: null, to: 'Actualizada' });
    }
    if (changes.length > 0) {
      await customerHistoryModel.log(client, {
        customerId: id,
        action: ACTIONS.EDICION,
        changes,
        actor,
        source
      });
    }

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
 * Registra un cambio de estado (activo / inactivo / eliminado) en el historial.
 */
const logStatusChange = (client, { id, action, from, to, actor }) =>
  customerHistoryModel.log(client, {
    customerId: id,
    action,
    changes: [{
      field: 'status',
      label: 'Estado',
      from: customerHistoryModel.formatValue('status', from),
      to: customerHistoryModel.formatValue('status', to)
    }],
    actor,
    source: SOURCES.CLIENTES
  });

/**
 * Inactivar cliente (cambiar estado a 'inactive')
 */
const deactivate = async (id, actor) => {
  const userId = actor?.id || null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener user_id del cliente
    const customerQuery = `SELECT user_id, referrer_id, status FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const { user_id: customerUserId, referrer_id, status: previousStatus } = customerResult.rows[0];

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

    await logStatusChange(client, { id, action: ACTIONS.INACTIVACION, from: previousStatus, to: 'inactive', actor });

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
const activate = async (id, actor) => {
  const userId = actor?.id || null;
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

    await logStatusChange(client, { id, action: ACTIONS.ACTIVACION, from: status, to: 'active', actor });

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
const remove = async (id, actor) => {
  const userId = actor?.id || null;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener user_id del cliente
    const customerQuery = `SELECT user_id, referrer_id, status FROM customers WHERE id = $1`;
    const customerResult = await client.query(customerQuery, [id]);
    if (!customerResult.rows[0]) {
      throw new Error('Cliente no encontrado');
    }
    const { user_id: customerUserId, referrer_id, status: previousStatus } = customerResult.rows[0];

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

    await logStatusChange(client, { id, action: ACTIONS.ELIMINACION, from: previousStatus, to: 'deleted', actor });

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
 * Actualizar nivel de lealtad (mismo flujo que una edición: queda en el historial)
 */
const updateLoyaltyLevel = (id, level, actor) =>
  update(id, {}, { loyalty_level: level }, actor);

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
  getStats,
  getRegistrars,
  getAuditSnapshot,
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
