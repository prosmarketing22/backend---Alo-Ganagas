const pool = require('../config/db');
const cashRegisterModel = require('./cashRegisterModel');
const customerHistoryModel = require('./customerHistoryModel');
const { buildLedger, suggestPaymentBehavior } = require('../services/creditLedgerService');
const {
  isValidPaymentBehavior,
  canEditPaymentBehavior,
  PAYMENT_BEHAVIOR_LABELS
} = require('../utils/customerConstants');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

/** Datos del cliente donde busca el listado de créditos (los del módulo Clientes + referencia) */
const CREDIT_CUSTOMER_HAYSTACK_SQL = searchHaystackSql(customerSearchColumns('u', 'c'), 'c.reference');

/**
 * Modelo para gestión de créditos de clientes
 * Maneja transacciones de crédito (cargos y abonos) y asignaciones de cobro
 */

/**
 * Deuda vencida del cliente (requiere el alias `c` = customers).
 * La deuda actual (c.pending_debt) se atribuye a los cargos más recientes
 * (equivale a aplicar los abonos FIFO, igual que orderModel.CREDIT_STATUS_JOIN);
 * lo pendiente de cargos cuyo vencimiento ya pasó es deuda vencida.
 */
const OVERDUE_DEBT_JOIN = `
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(LEAST(x.amount, GREATEST(c.pending_debt - x.newer_charges, 0))), 0) AS overdue_debt,
      MIN(x.due_date) FILTER (WHERE LEAST(x.amount, GREATEST(c.pending_debt - x.newer_charges, 0)) > 0) AS oldest_overdue_due_date
    FROM (
      SELECT
        t.amount,
        t.due_date,
        COALESCE(SUM(t.amount) OVER (ORDER BY t.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer_charges
      FROM customer_credit_transactions t
      WHERE t.customer_id = c.id
        AND t.transaction_type = 'CARGO'
        AND t.status = 'active'
        AND c.pending_debt > 0
    ) x
    WHERE x.due_date < (NOW() AT TIME ZONE 'America/Lima')::date
  ) od ON true
`;

/**
 * Reevalúa el riesgo de cobranza del cliente tras un cobro ya confirmado.
 * require diferido: creditRiskService depende de este modelo.
 */
const reevaluateCreditRisk = (customerId) => {
  require('../services/creditRiskService').reevaluateCustomer(customerId);
};

/**
 * Error con código HTTP para que el controlador responda el estado correcto.
 */
const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

// ============================================
// COMPORTAMIENTO DE PAGO
// ============================================

/**
 * Aplica la calificación de comportamiento de pago al registrar un cobro.
 * - Sin valor: conserva la calificación vigente.
 * - Solo Gerencia puede cambiarla (Base/Repartidor la registran tal cual está).
 * - Todo cambio queda en el historial del cliente.
 * @returns {Promise<string>} calificación vigente después del cobro
 */
const applyPaymentBehavior = async (db, { customerId, behavior, actor, source, notes }) => {
  const current = await db.query('SELECT payment_behavior FROM customers WHERE id = $1', [customerId]);
  if (current.rows.length === 0) throw httpError(404, 'Cliente no encontrado');
  const currentBehavior = current.rows[0].payment_behavior;

  if (behavior === undefined || behavior === null || behavior === '' || behavior === currentBehavior) {
    return currentBehavior;
  }
  if (!isValidPaymentBehavior(behavior)) {
    throw httpError(400, 'Comportamiento de pago inválido. Valores permitidos: PUNTUAL, DEMORA, RIESGO');
  }
  if (!canEditPaymentBehavior(actor?.role_code)) {
    throw httpError(403, 'Solo Gerencia puede modificar el comportamiento de pago');
  }

  await db.query(
    `UPDATE customers
     SET payment_behavior = $2, user_id_modification = $3, date_time_modification = NOW()
     WHERE id = $1`,
    [customerId, behavior, actor?.id || null]
  );
  await customerHistoryModel.log(db, {
    customerId,
    action: customerHistoryModel.ACTIONS.COMPORTAMIENTO_PAGO,
    changes: [{
      field: 'payment_behavior',
      label: 'Comportamiento de pago',
      from: PAYMENT_BEHAVIOR_LABELS[currentBehavior] || currentBehavior,
      to: PAYMENT_BEHAVIOR_LABELS[behavior]
    }],
    actor,
    source,
    notes
  });
  return behavior;
};

// ============================================
// LIBRO DE CRÉDITOS (vencimientos y puntualidad)
// ============================================

/**
 * Transacciones activas para construir el libro FIFO.
 * @param {number|null} customerId - null = todos los clientes
 */
const getLedgerTransactions = async (customerId = null) => {
  const params = [];
  let where = `WHERE t.status = 'active'`;
  if (customerId) {
    params.push(customerId);
    where += ` AND t.customer_id = $1`;
  }
  const result = await pool.query(`
    SELECT
      t.id, t.customer_id, t.transaction_type, t.origin, t.amount,
      t.previous_debt, t.new_debt, t.order_id, t.description,
      t.payment_method, t.voucher_path, t.payment_behavior,
      t.date_time_registration,
      to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
      t.credit_days,
      o.order_number,
      u_collected.full_name AS collected_by_name,
      u_registered.full_name AS registered_by_name
    FROM customer_credit_transactions t
    LEFT JOIN orders o ON o.id = t.order_id
    LEFT JOIN users u_collected ON u_collected.id = t.collected_by
    LEFT JOIN users u_registered ON u_registered.id = t.user_id_registration
    ${where}
    ORDER BY t.customer_id, t.id
  `, params);
  return result.rows;
};

/**
 * Libro de créditos de un cliente: créditos con vencimiento y estado,
 * pagos con su aplicación, indicadores y calificación sugerida.
 */
const getCustomerLedger = async (customerId) => {
  const transactions = await getLedgerTransactions(customerId);
  const ledger = buildLedger(transactions);
  return {
    ...ledger,
    charges: [...ledger.charges].reverse(),
    payments: [...ledger.payments].reverse(),
    suggestion: suggestPaymentBehavior(ledger.summary)
  };
};

// ============================================
// CONSULTAS DE TRANSACCIONES
// ============================================

/**
 * Obtener todas las transacciones de crédito con filtros
 */
const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 20,
    customer_id,
    transaction_type,
    origin,
    date_from,
    date_to,
    status = 'active'
  } = filters;
  const offset = (page - 1) * limit;

  let whereClause = `WHERE cct.status = $1`;
  const params = [status];
  let paramIndex = 2;

  if (customer_id) {
    whereClause += ` AND cct.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (transaction_type) {
    whereClause += ` AND cct.transaction_type = $${paramIndex++}`;
    params.push(transaction_type);
  }

  if (origin) {
    whereClause += ` AND cct.origin = $${paramIndex++}`;
    params.push(origin);
  }

  if (date_from) {
    whereClause += ` AND cct.date_time_registration >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND cct.date_time_registration <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM customer_credit_transactions cct
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      cct.id,
      cct.customer_id,
      cct.transaction_type,
      cct.origin,
      cct.amount,
      cct.previous_debt,
      cct.new_debt,
      cct.order_id,
      cct.description,
      cct.voucher_path,
      cct.collected_by,
      cct.collection_date,
      cct.payment_method,
      cct.status,
      cct.date_time_registration,
      u_customer.full_name AS customer_name,
      u_customer.phone AS customer_phone,
      c.credit_limit,
      c.pending_debt AS current_debt,
      o.order_number,
      u_collected.full_name AS collected_by_name,
      u_registered.full_name AS registered_by_name
    FROM customer_credit_transactions cct
    JOIN customers c ON cct.customer_id = c.id
    JOIN users u_customer ON c.user_id = u_customer.id
    LEFT JOIN orders o ON cct.order_id = o.id
    LEFT JOIN users u_collected ON cct.collected_by = u_collected.id
    LEFT JOIN users u_registered ON cct.user_id_registration = u_registered.id
    ${whereClause}
    ORDER BY cct.date_time_registration DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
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
 * Obtener transacción por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      cct.*,
      u_customer.full_name AS customer_name,
      u_customer.phone AS customer_phone,
      c.credit_limit,
      c.pending_debt AS current_debt,
      o.order_number,
      u_collected.full_name AS collected_by_name,
      u_registered.full_name AS registered_by_name
    FROM customer_credit_transactions cct
    JOIN customers c ON cct.customer_id = c.id
    JOIN users u_customer ON c.user_id = u_customer.id
    LEFT JOIN orders o ON cct.order_id = o.id
    LEFT JOIN users u_collected ON cct.collected_by = u_collected.id
    LEFT JOIN users u_registered ON cct.user_id_registration = u_registered.id
    WHERE cct.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener historial de crédito de un cliente
 */
const getByCustomer = async (customerId, filters = {}) => {
  const { page = 1, limit = 20 } = filters;
  const offset = (page - 1) * limit;

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM customer_credit_transactions
    WHERE customer_id = $1 AND status = 'active'
  `;
  const countResult = await pool.query(countQuery, [customerId]);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      cct.id,
      cct.transaction_type,
      cct.origin,
      cct.amount,
      cct.previous_debt,
      cct.new_debt,
      cct.order_id,
      cct.description,
      cct.voucher_path,
      cct.payment_method,
      cct.collection_date,
      cct.date_time_registration,
      to_char(cct.due_date, 'YYYY-MM-DD') AS due_date,
      cct.credit_days,
      cct.payment_behavior,
      o.order_number,
      u_collected.full_name AS collected_by_name,
      u_registered.full_name AS registered_by_name
    FROM customer_credit_transactions cct
    LEFT JOIN orders o ON cct.order_id = o.id
    LEFT JOIN users u_collected ON cct.collected_by = u_collected.id
    LEFT JOIN users u_registered ON cct.user_id_registration = u_registered.id
    WHERE cct.customer_id = $1 AND cct.status = 'active'
    ORDER BY cct.date_time_registration DESC
    LIMIT $2 OFFSET $3
  `;
  const result = await pool.query(query, [customerId, limit, offset]);

  // Obtener datos del cliente
  const customerQuery = `
    SELECT
      c.id,
      c.credit_limit,
      c.credit_days,
      c.pending_debt,
      c.payment_behavior,
      od.overdue_debt,
      u.full_name,
      u.phone
    FROM customers c
    JOIN users u ON c.user_id = u.id
    ${OVERDUE_DEBT_JOIN}
    WHERE c.id = $1
  `;
  const customerResult = await pool.query(customerQuery, [customerId]);
  const customer = customerResult.rows[0];

  return {
    customer: {
      ...customer,
      available_credit: parseFloat(customer?.credit_limit || 0) - parseFloat(customer?.pending_debt || 0)
    },
    transactions: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener clientes con deuda pendiente
 */
const getCustomersWithDebt = async (filters = {}) => {
  const { page = 1, limit = 20, search, has_debt_only = true, order_by = 'pending_debt' } = filters;
  const offset = (page - 1) * limit;

  let whereClause = `WHERE c.status = 'active'`;
  const params = [];
  let paramIndex = 1;

  if (has_debt_only) {
    whereClause += ` AND c.pending_debt > 0`;
  } else {
    // Mostrar todos los relacionados con créditos: tienen límite O tienen deuda pendiente
    whereClause += ` AND (c.credit_limit > 0 OR c.pending_debt > 0)`;
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  if (search) {
    const addParam = (value) => {
      params.push(value);
      return `$${paramIndex++}`;
    };
    searchConditions(search, addParam, CREDIT_CUSTOMER_HAYSTACK_SQL).forEach((condition) => {
      whereClause += ` AND ${condition}`;
    });
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*)
    FROM customers c
    JOIN users u ON c.user_id = u.id
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Determinar ordenamiento
  let orderClause = 'ORDER BY c.pending_debt DESC';
  if (order_by === 'name') {
    orderClause = 'ORDER BY u.full_name ASC';
  } else if (order_by === 'credit_limit') {
    orderClause = 'ORDER BY c.credit_limit DESC';
  }

  // Main query
  const query = `
    SELECT
      c.id,
      c.credit_limit,
      c.credit_days,
      c.pending_debt,
      c.payment_behavior,
      od.overdue_debt,
      (c.credit_limit - c.pending_debt) AS available_credit,
      u.full_name,
      u.phone,
      u.email,
      c.address,
      c.reference,
      (
        SELECT MAX(date_time_registration)
        FROM customer_credit_transactions
        WHERE customer_id = c.id AND status = 'active'
      ) AS last_transaction_date,
      (
        SELECT COUNT(*)
        FROM customer_credit_transactions
        WHERE customer_id = c.id AND status = 'active'
      ) AS total_transactions
    FROM customers c
    JOIN users u ON c.user_id = u.id
    ${OVERDUE_DEBT_JOIN}
    ${whereClause}
    ${orderClause}
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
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
 * Obtener resumen de créditos para dashboard
 */
const getSummary = async () => {
  const query = `
    SELECT
      -- Total deuda pendiente de todos los clientes
      COALESCE(SUM(c.pending_debt), 0) AS total_pending_debt,
      -- Total crédito otorgado (suma de límites)
      COALESCE(SUM(c.credit_limit), 0) AS total_credit_granted,
      -- Total disponible (límites - deudas)
      COALESCE(SUM(c.credit_limit - c.pending_debt), 0) AS total_available_credit,
      -- Clientes con crédito habilitado
      COUNT(CASE WHEN c.credit_limit > 0 THEN 1 END) AS customers_with_credit,
      -- Clientes con deuda
      COUNT(CASE WHEN c.pending_debt > 0 THEN 1 END) AS customers_with_debt,
      -- Clientes con límite alcanzado
      COUNT(CASE WHEN c.pending_debt >= c.credit_limit AND c.credit_limit > 0 THEN 1 END) AS customers_at_limit
    FROM customers c
    WHERE c.status = 'active'
  `;
  const result = await pool.query(query);
  const summary = result.rows[0];

  // Obtener transacciones de hoy
  const todayQuery = `
    SELECT
      COUNT(CASE WHEN transaction_type = 'CARGO' THEN 1 END) AS charges_today,
      COALESCE(SUM(CASE WHEN transaction_type = 'CARGO' THEN amount ELSE 0 END), 0) AS charges_amount_today,
      COUNT(CASE WHEN transaction_type = 'ABONO' THEN 1 END) AS payments_today,
      COALESCE(SUM(CASE WHEN transaction_type = 'ABONO' THEN amount ELSE 0 END), 0) AS payments_amount_today
    FROM customer_credit_transactions
    WHERE DATE(date_time_registration) = CURRENT_DATE
      AND status = 'active'
  `;
  const todayResult = await pool.query(todayQuery);
  const today = todayResult.rows[0];

  return {
    ...summary,
    ...today,
    total_pending_debt: parseFloat(summary.total_pending_debt),
    total_credit_granted: parseFloat(summary.total_credit_granted),
    total_available_credit: parseFloat(summary.total_available_credit),
    charges_amount_today: parseFloat(today.charges_amount_today),
    payments_amount_today: parseFloat(today.payments_amount_today)
  };
};

// ============================================
// OPERACIONES DE CARGO (AUMENTAR DEUDA)
// ============================================

/**
 * Crear transacción de cargo (aumenta deuda)
 * Usado internamente por orderModel al entregar pedido a crédito
 */
const createCharge = async (data, client = null) => {
  const dbClient = client || pool;
  const {
    customer_id,
    amount,
    order_id = null,
    origin = 'VENTA_CREDITO',
    description,
    user_id
  } = data;

  // Obtener deuda actual
  const customerQuery = `SELECT pending_debt FROM customers WHERE id = $1`;
  const customerResult = await dbClient.query(customerQuery, [customer_id]);

  if (customerResult.rows.length === 0) {
    throw new Error('Cliente no encontrado');
  }

  const previousDebt = parseFloat(customerResult.rows[0].pending_debt);
  const newDebt = previousDebt + parseFloat(amount);

  // Crear transacción
  const insertQuery = `
    INSERT INTO customer_credit_transactions (
      customer_id, transaction_type, origin, amount,
      previous_debt, new_debt, order_id, description,
      status, user_id_registration
    ) VALUES ($1, 'CARGO', $2, $3, $4, $5, $6, $7, 'active', $8)
    RETURNING *
  `;
  const result = await dbClient.query(insertQuery, [
    customer_id, origin, amount, previousDebt, newDebt,
    order_id, description, user_id
  ]);

  // Actualizar pending_debt del cliente
  const updateQuery = `
    UPDATE customers SET pending_debt = $2 WHERE id = $1
  `;
  await dbClient.query(updateQuery, [customer_id, newDebt]);

  return result.rows[0];
};

// ============================================
// OPERACIONES DE ABONO (REDUCIR DEUDA)
// ============================================

/**
 * Registrar pago/abono de deuda.
 * Debe ejecutarse dentro de una transacción (client) porque también aplica la
 * calificación de comportamiento de pago y la guarda en el abono.
 * @param {Object} data
 * @param {string} data.payment_behavior - PUNTUAL | DEMORA | RIESGO (opcional; solo Gerencia la cambia)
 * @param {Object} data.actor - { id, role_code } de quien registra
 * @param {string} data.source - módulo desde el que se registra (historial)
 */
const createPayment = async (data, client) => {
  const dbClient = client;
  const {
    customer_id,
    amount,
    payment_method,
    voucher_path = null,
    description = null,
    collected_by,
    user_id,
    payment_behavior,
    actor = { id: user_id },
    source = customerHistoryModel.SOURCES.COBRO
  } = data;

  // Obtener deuda actual (bloqueando la fila del cliente hasta terminar)
  const customerQuery = `SELECT pending_debt FROM customers WHERE id = $1 FOR UPDATE`;
  const customerResult = await dbClient.query(customerQuery, [customer_id]);

  if (customerResult.rows.length === 0) {
    throw httpError(404, 'Cliente no encontrado');
  }

  const previousDebt = parseFloat(customerResult.rows[0].pending_debt);
  const paymentAmount = Math.min(parseFloat(amount), previousDebt); // No permitir pagar más de lo que debe
  const newDebt = previousDebt - paymentAmount;

  // Determinar origen
  const origin = newDebt === 0 ? 'PAGO_TOTAL' : 'PAGO_PARCIAL';

  // Calificación de comportamiento de pago vigente tras este cobro
  const effectiveBehavior = await applyPaymentBehavior(dbClient, {
    customerId: customer_id,
    behavior: payment_behavior,
    actor,
    source,
    notes: `Calificado al registrar un pago de S/ ${paymentAmount.toFixed(2)}`
  });

  // Crear transacción
  const insertQuery = `
    INSERT INTO customer_credit_transactions (
      customer_id, transaction_type, origin, amount,
      previous_debt, new_debt, description, voucher_path,
      collected_by, collection_date, payment_method,
      status, user_id_registration, payment_behavior
    ) VALUES ($1, 'ABONO', $2, $3, $4, $5, $6, $7, $8, NOW(), $9, 'active', $10, $11)
    RETURNING *
  `;
  const result = await dbClient.query(insertQuery, [
    customer_id, origin, paymentAmount, previousDebt, newDebt,
    description || `Pago ${origin === 'PAGO_TOTAL' ? 'total' : 'parcial'} de deuda`,
    voucher_path, collected_by, payment_method, user_id, effectiveBehavior
  ]);

  // Actualizar pending_debt del cliente
  const updateQuery = `
    UPDATE customers SET pending_debt = $2 WHERE id = $1
  `;
  await dbClient.query(updateQuery, [customer_id, newDebt]);

  return result.rows[0];
};

/**
 * Crear ajuste manual de crédito (solo GERENTE)
 */
const createAdjustment = async (data) => {
  const {
    customer_id,
    amount,
    adjustment_type, // 'add' para sumar deuda, 'subtract' para restar
    description,
    user_id
  } = data;

  // Obtener datos del cliente incluyendo límite de crédito
  const customerQuery = `SELECT pending_debt, credit_limit FROM customers WHERE id = $1`;
  const customerResult = await pool.query(customerQuery, [customer_id]);

  if (customerResult.rows.length === 0) {
    throw new Error('Cliente no encontrado');
  }

  const previousDebt = parseFloat(customerResult.rows[0].pending_debt);
  const creditLimit = parseFloat(customerResult.rows[0].credit_limit || 0);

  // Validar que el cliente tenga crédito habilitado
  if (creditLimit === 0) {
    throw new Error('El cliente no tiene crédito habilitado. Configure primero un límite de crédito.');
  }

  let newDebt;
  let transactionType;

  if (adjustment_type === 'add') {
    newDebt = previousDebt + parseFloat(amount);

    // Validar que no exceda el límite de crédito
    if (newDebt > creditLimit) {
      const availableCredit = creditLimit - previousDebt;
      throw new Error(`El ajuste excedería el límite de crédito. Crédito disponible: S/${availableCredit.toFixed(2)}`);
    }

    transactionType = 'CARGO';
  } else {
    newDebt = Math.max(0, previousDebt - parseFloat(amount));
    transactionType = 'ABONO';
  }

  // Crear transacción
  const insertQuery = `
    INSERT INTO customer_credit_transactions (
      customer_id, transaction_type, origin, amount,
      previous_debt, new_debt, description,
      status, user_id_registration
    ) VALUES ($1, $2, 'AJUSTE_MANUAL', $3, $4, $5, $6, 'active', $7)
    RETURNING *
  `;
  const result = await pool.query(insertQuery, [
    customer_id, transactionType, Math.abs(parseFloat(amount)),
    previousDebt, newDebt, description || 'Ajuste manual de crédito', user_id
  ]);

  // Actualizar pending_debt del cliente
  const updateQuery = `
    UPDATE customers SET pending_debt = $2 WHERE id = $1
  `;
  await pool.query(updateQuery, [customer_id, newDebt]);

  return result.rows[0];
};

// ============================================
// VALIDACIONES
// ============================================

/**
 * Validar si cliente puede usar crédito.
 * Es el punto único por el que pasan todos los pedidos a crédito (registro,
 * portal del cliente, entrega y pago mixto). Un cliente en "Riesgo de
 * cobranza" nunca puede comprar a crédito, aunque tenga límite configurado.
 */
const validateCreditLimit = async (customerId, amount) => {
  const query = `
    SELECT
      c.credit_limit,
      c.pending_debt,
      c.payment_behavior,
      (c.credit_limit - c.pending_debt) AS available_credit,
      u.full_name
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.id = $1
  `;
  const result = await pool.query(query, [customerId]);

  if (result.rows.length === 0) {
    return { allowed: false, reason: 'Cliente no encontrado' };
  }

  const customer = result.rows[0];
  const creditLimit = parseFloat(customer.credit_limit);
  const currentDebt = parseFloat(customer.pending_debt);
  const availableCredit = creditLimit - currentDebt;

  if (customer.payment_behavior === 'RIESGO') {
    return {
      allowed: false,
      blocked_by_risk: true,
      reason: 'Cliente en riesgo de cobranza: el pedido debe pagarse, no se permite crédito',
      credit_limit: creditLimit,
      current_debt: currentDebt,
      available_credit: 0
    };
  }

  if (creditLimit === 0) {
    return {
      allowed: false,
      reason: 'Cliente no tiene crédito habilitado',
      credit_limit: 0,
      current_debt: currentDebt,
      available_credit: 0
    };
  }

  if (parseFloat(amount) > availableCredit) {
    return {
      allowed: false,
      reason: `Crédito insuficiente. Disponible: S/${availableCredit.toFixed(2)}`,
      credit_limit: creditLimit,
      current_debt: currentDebt,
      available_credit: availableCredit
    };
  }

  return {
    allowed: true,
    credit_limit: creditLimit,
    current_debt: currentDebt,
    available_credit: availableCredit
  };
};

// ============================================
// ASIGNACIONES DE COBRO (REPARTIDOR)
// ============================================

/**
 * Autoasignar cobro a repartidor
 */
const assignCollection = async (customerId, userId) => {
  // Verificar que el cliente tenga deuda
  const customerQuery = `
    SELECT pending_debt FROM customers WHERE id = $1 AND pending_debt > 0
  `;
  const customerResult = await pool.query(customerQuery, [customerId]);

  if (customerResult.rows.length === 0) {
    throw new Error('Cliente no tiene deuda pendiente');
  }

  // Verificar que no exista asignación pendiente para este cliente
  const existingQuery = `
    SELECT id FROM credit_collection_assignments
    WHERE customer_id = $1 AND status = 'PENDIENTE'
  `;
  const existingResult = await pool.query(existingQuery, [customerId]);

  if (existingResult.rows.length > 0) {
    throw new Error('Ya existe una asignación pendiente para este cliente');
  }

  // Crear asignación (expira en 24 horas)
  const insertQuery = `
    INSERT INTO credit_collection_assignments (
      customer_id, assigned_to, assigned_at, expires_at,
      status, user_id_registration
    ) VALUES ($1, $2, NOW(), NOW() + INTERVAL '24 hours', 'PENDIENTE', $2)
    RETURNING *
  `;
  const result = await pool.query(insertQuery, [customerId, userId]);

  return result.rows[0];
};

/**
 * Obtener mis asignaciones de cobro (repartidor)
 */
const getMyAssignments = async (userId, filters = {}) => {
  const { status = 'PENDIENTE' } = filters;

  const query = `
    SELECT
      cca.id,
      cca.customer_id,
      cca.assigned_at,
      cca.expires_at,
      cca.status,
      cca.collected_amount,
      cca.notes,
      c.pending_debt,
      c.credit_limit,
      c.payment_behavior,
      c.address,
      c.reference,
      u.full_name AS customer_name,
      u.phone AS customer_phone
    FROM credit_collection_assignments cca
    JOIN customers c ON cca.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE cca.assigned_to = $1
      AND cca.status = $2
    ORDER BY cca.assigned_at DESC
  `;
  const result = await pool.query(query, [userId, status]);

  return result.rows;
};

/**
 * Completar asignación de cobro
 */
const completeAssignment = async (assignmentId, data, userId) => {
  const {
    amount, payment_method, voucher_path = null, notes = null, fise_dni = null,
    mixed_payment_details = null, payment_behavior, actor = { id: userId }
  } = data;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Obtener asignación
    const assignmentQuery = `
      SELECT * FROM credit_collection_assignments
      WHERE id = $1 AND status = 'PENDIENTE'
    `;
    const assignmentResult = await client.query(assignmentQuery, [assignmentId]);

    if (assignmentResult.rows.length === 0) {
      throw new Error('Asignación no encontrada o ya completada');
    }

    const assignment = assignmentResult.rows[0];

    // Verificar que el usuario asignado sea el que completa
    if (assignment.assigned_to !== userId) {
      throw new Error('No tienes permiso para completar esta asignación');
    }

    // Verificar que el repartidor tenga caja abierta
    const cashRegisterId = await cashRegisterModel.requireOpenRegisterForCollection(
      userId,
      client,
      'Tu caja está cerrada. Debes tener una caja abierta para registrar cobranzas.'
    );

    // Construir descripción con detalles adicionales
    let description = `Cobro de crédito - Asignación #${assignmentId}`;
    if (fise_dni) description += ` | DNI FISE: ${fise_dni}`;
    if (mixed_payment_details) description += ` | Mixto: ${JSON.stringify(mixed_payment_details)}`;
    if (notes) description += ` | ${notes}`;

    // Registrar el pago
    const paymentResult = await createPayment({
      customer_id: assignment.customer_id,
      amount,
      payment_method,
      voucher_path,
      description,
      collected_by: userId,
      user_id: userId,
      payment_behavior,
      actor
    }, client);

    // Registrar el cobro en la caja del repartidor
    if (payment_method === 'MIXTO' && mixed_payment_details && Array.isArray(mixed_payment_details)) {
      for (const payment of mixed_payment_details) {
        if (parseFloat(payment.amount) > 0) {
          await cashRegisterModel.registerCreditCollection(
            cashRegisterId,
            payment.method,
            parseFloat(payment.amount),
            client
          );
        }
      }
    } else {
      await cashRegisterModel.registerCreditCollection(
        cashRegisterId,
        payment_method,
        parseFloat(amount),
        client
      );
    }

    // Actualizar asignación
    const updateQuery = `
      UPDATE credit_collection_assignments
      SET status = 'COMPLETADO',
          collected_amount = $2,
          collection_transaction_id = $3,
          notes = $4
      WHERE id = $1
      RETURNING *
    `;
    await client.query(updateQuery, [
      assignmentId, amount, paymentResult.id, notes
    ]);

    await client.query('COMMIT');
    reevaluateCreditRisk(assignment.customer_id);

    return paymentResult;

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Registrar cobro de crédito asignándolo a un repartidor (usado por Base)
 * Verifica que el repartidor tenga caja abierta y registra el cobro
 */
const registerCollectionForDeliverer = async (data, registeredByUserId) => {
  const {
    customer_id,
    amount,
    payment_method,
    voucher_path = null,
    description = null,
    deliverer_id,
    mixed_payment_details = null,
    payment_behavior,
    actor = { id: registeredByUserId }
  } = data;

  if (!deliverer_id) {
    throw new Error('Debe especificar el repartidor');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el repartidor tenga caja abierta
    const cashRegisterId = await cashRegisterModel.requireOpenRegisterForCollection(
      deliverer_id,
      client
    );

    // Registrar el pago
    const paymentResult = await createPayment({
      customer_id,
      amount,
      payment_method,
      voucher_path,
      description: description || 'Cobro registrado por Base',
      collected_by: deliverer_id,
      user_id: registeredByUserId,
      payment_behavior,
      actor
    }, client);

    // Registrar el cobro en la caja del repartidor
    if (payment_method === 'MIXTO' && mixed_payment_details && Array.isArray(mixed_payment_details)) {
      for (const payment of mixed_payment_details) {
        if (parseFloat(payment.amount) > 0) {
          await cashRegisterModel.registerCreditCollection(
            cashRegisterId,
            payment.method,
            parseFloat(payment.amount),
            client
          );
        }
      }
    } else {
      await cashRegisterModel.registerCreditCollection(
        cashRegisterId,
        payment_method,
        parseFloat(amount),
        client
      );
    }

    await client.query('COMMIT');
    reevaluateCreditRisk(customer_id);

    return paymentResult;

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Cancelar asignación de cobro
 */
const cancelAssignment = async (assignmentId, userId) => {
  const query = `
    UPDATE credit_collection_assignments
    SET status = 'CANCELADO'
    WHERE id = $1 AND assigned_to = $2 AND status = 'PENDIENTE'
    RETURNING *
  `;
  const result = await pool.query(query, [assignmentId, userId]);

  if (result.rows.length === 0) {
    throw new Error('Asignación no encontrada o no puedes cancelarla');
  }

  return result.rows[0];
};

/**
 * Obtener asignaciones por cliente
 */
const getAssignmentsByCustomer = async (customerId) => {
  const query = `
    SELECT
      cca.*,
      u.full_name AS assigned_to_name
    FROM credit_collection_assignments cca
    JOIN users u ON cca.assigned_to = u.id
    WHERE cca.customer_id = $1
    ORDER BY cca.assigned_at DESC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

// ============================================
// EXPORTAR MÓDULO
// ============================================

module.exports = {
  // SQL compartido
  OVERDUE_DEBT_JOIN,

  // Consultas
  getAll,
  getById,
  getByCustomer,
  getCustomersWithDebt,
  getSummary,

  // Libro de créditos y comportamiento de pago
  getLedgerTransactions,
  getCustomerLedger,
  applyPaymentBehavior,

  // Operaciones de cargo
  createCharge,

  // Operaciones de abono
  createPayment,
  createAdjustment,

  // Validaciones
  validateCreditLimit,

  // Asignaciones de cobro
  assignCollection,
  getMyAssignments,
  completeAssignment,
  cancelAssignment,
  getAssignmentsByCustomer,

  // Base
  registerCollectionForDeliverer
};
