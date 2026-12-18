const pool = require('../config/db');

/**
 * MODELO DE CAJA DE MOTORIZADOS
 * Maneja apertura, cierre, gastos y aprobación de cajas
 */

// Métodos de pago válidos
const PAYMENT_METHODS = ['EFECTIVO', 'YAPE', 'PLIN', 'FISE', 'TRANSFERENCIA', 'CREDITO', 'MIXTO'];

// Métodos que se pueden asignar como saldo inicial de una caja.
// MIXTO y CREDITO no son dinero en la caja: un cobro mixto se reparte en sus
// métodos reales (efectivo, yape...) y el crédito no suma a caja, así que un
// saldo en ellos nunca recibe ingresos ni se puede gastar.
const NON_ASSIGNABLE_METHODS = ['MIXTO', 'CREDITO'];
const OPENING_PAYMENT_METHODS = PAYMENT_METHODS.filter(m => !NON_ASSIGNABLE_METHODS.includes(m));

/**
 * Obtener caja activa o pendiente de accion de un usuario
 * Incluye: ABIERTA (para operar) y OBSERVADA (para justificar)
 */
const getActiveByUserId = async (userId) => {
  const query = `
    SELECT
      cr.*,
      u.full_name AS user_name,
      u.phone AS user_phone,
      (
        SELECT json_agg(json_build_object(
          'id', crb.id,
          'payment_method', crb.payment_method,
          'opening_amount', crb.opening_amount,
          'sales_amount', crb.sales_amount,
          'expenses_amount', crb.expenses_amount,
          'expected_amount', crb.expected_amount,
          'actual_amount', crb.actual_amount,
          'difference', crb.difference
        ) ORDER BY crb.payment_method)
        FROM cash_register_balances crb
        WHERE crb.cash_register_id = cr.id AND crb.status = 'active'
      ) AS balances,
      (
        SELECT json_agg(json_build_object(
          'id', cro.id,
          'observation_type', cro.observation_type,
          'message', cro.message,
          'created_by', cro.created_by,
          'created_by_name', obs_user.full_name,
          'created_at', cro.created_at
        ) ORDER BY cro.created_at DESC)
        FROM cash_register_observations cro
        LEFT JOIN users obs_user ON cro.created_by = obs_user.id
        WHERE cro.cash_register_id = cr.id AND cro.status = 'active'
      ) AS observations,
      (
        SELECT json_agg(json_build_object(
          'id', cre.id,
          'category_id', cre.category_id,
          'category_name', ec.name,
          'payment_method', cre.payment_method,
          'amount', cre.amount,
          'description', cre.description,
          'voucher_path', cre.voucher_path,
          'expense_date', cre.expense_date
        ) ORDER BY cre.expense_date DESC)
        FROM cash_register_expenses cre
        LEFT JOIN expense_categories ec ON cre.category_id = ec.id
        WHERE cre.cash_register_id = cr.id AND cre.status = 'active'
      ) AS expenses,
      (
        SELECT json_agg(json_build_object(
          'id', cct.id,
          'customer_id', cct.customer_id,
          'customer_name', cust_user.full_name,
          'customer_phone', cust_user.phone,
          'amount', cct.amount,
          'payment_method', cct.payment_method,
          'origin', cct.origin,
          'previous_debt', cct.previous_debt,
          'new_debt', cct.new_debt,
          'voucher_path', cct.voucher_path,
          'collection_date', cct.collection_date
        ) ORDER BY cct.collection_date DESC)
        FROM customer_credit_transactions cct
        JOIN customers cust ON cct.customer_id = cust.id
        JOIN users cust_user ON cust.user_id = cust_user.id
        WHERE cct.collected_by = cr.user_id
          AND cct.transaction_type = 'ABONO'
          AND cct.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL')
          AND cct.status = 'active'
          AND cct.collection_date >= cr.open_time
          AND (cr.close_time IS NULL OR cct.collection_date <= cr.close_time)
      ) AS credit_collections
    FROM cash_registers cr
    JOIN users u ON cr.user_id = u.id
    WHERE cr.user_id = $1
      AND cr.register_status IN ('ABIERTA', 'OBSERVADA')
      AND cr.status = 'active'
    ORDER BY
      CASE cr.register_status
        WHEN 'ABIERTA' THEN 1
        WHEN 'OBSERVADA' THEN 2
      END,
      cr.open_time DESC
    LIMIT 1
  `;
  const result = await pool.query(query, [userId]);
  return attachServiceIncomes(result.rows[0] || null);
};

/**
 * Cobros de servicios a domicilio (mantenimiento y reparación, lavado de cocina) que entraron a la caja.
 * Ya están sumados en los balances; se listan para que el movimiento se vea.
 * Lectura aparte y tolerante: si falla, la caja se muestra igual que antes.
 */
const attachServiceIncomes = async (register) => {
  if (!register) return register;
  try {
    const { rows } = await pool.query(`
      SELECT p.id, p.amount, p.payment_method, p.operation_number, p.paid_at,
             r.id AS request_id, r.code, r.service_kind, r.cleaning_type_label, r.work_type_label, r.address, r.district,
             cu.full_name AS customer_name
      FROM home_service_payments p
      JOIN home_service_requests r ON r.id = p.request_id
      JOIN customers c ON c.id = r.customer_id
      JOIN users cu ON cu.id = c.user_id
      WHERE p.cash_register_id = $1 AND p.status = 'active'
      ORDER BY p.paid_at DESC
    `, [register.id]);
    register.service_incomes = rows;
  } catch (error) {
    console.error('No se pudieron leer los cobros de servicios de la caja:', error.message);
    register.service_incomes = [];
  }
  return register;
};

/**
 * Verificar si usuario tiene caja abierta
 */
const hasOpenRegister = async (userId) => {
  const query = `
    SELECT COUNT(*) as count
    FROM cash_registers
    WHERE user_id = $1
      AND register_status = 'ABIERTA'
      AND status = 'active'
  `;
  const result = await pool.query(query, [userId]);
  return parseInt(result.rows[0].count) > 0;
};

/**
 * Exigir caja abierta para registrar una cobranza a nombre de un usuario.
 * Misma regla que las ventas: ningún movimiento puede asociarse a una caja cerrada.
 * @param {number} userId - Usuario a cuyo nombre se registra el cobro
 * @param {Object} client - Cliente de la transacción en curso
 * @param {string} [message] - Mensaje de error personalizado
 * @returns {Promise<number>} ID de la caja abierta
 */
const requireOpenRegisterForCollection = async (userId, client, message = null) => {
  const result = await client.query(`
    SELECT id FROM cash_registers
    WHERE user_id = $1 AND register_status = 'ABIERTA' AND status = 'active'
    LIMIT 1
  `, [userId]);

  if (result.rows.length > 0) {
    return result.rows[0].id;
  }

  let errorMessage = message;
  if (!errorMessage) {
    const userResult = await client.query('SELECT full_name FROM users WHERE id = $1', [userId]);
    const name = userResult.rows[0]?.full_name || 'El repartidor';
    errorMessage = `${name} tiene la caja cerrada. Debe tener una caja abierta para registrar cobranzas a su nombre.`;
  }
  const error = new Error(errorMessage);
  error.status = 400;
  throw error;
};

/**
 * Abrir nueva caja
 * @param {Object} data - Datos de apertura
 * @param {number} userId - Usuario que abre la caja
 */
const openRegister = async (data, userId) => {
  const { user_id, opening_balances = [], notes } = data;

  // Verificar que no tenga caja abierta
  const hasOpen = await hasOpenRegister(user_id);
  if (hasOpen) {
    throw new Error('El usuario ya tiene una caja abierta. Debe cerrarla primero.');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Generar número de caja único: CAJA-YYYYMMDD-NNN
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `CAJA-${dateStr}-`;

    // Obtener el siguiente número secuencial del día
    const seqQuery = `
      SELECT COALESCE(MAX(CAST(SUBSTRING(register_number FROM 15) AS INTEGER)), 0) + 1 AS next_seq
      FROM cash_registers
      WHERE register_number LIKE $1
    `;
    const seqResult = await client.query(seqQuery, [`${prefix}%`]);
    const nextSeq = seqResult.rows[0].next_seq;
    const registerNumber = `${prefix}${String(nextSeq).padStart(3, '0')}`;

    // Crear registro de caja con número generado
    const insertQuery = `
      INSERT INTO cash_registers (
        register_number, user_id, open_date, open_time, register_status, closing_notes,
        status, user_id_registration
      ) VALUES ($1, $2, CURRENT_DATE, NOW(), 'ABIERTA', $3, 'active', $4)
      RETURNING *
    `;
    const result = await client.query(insertQuery, [registerNumber, user_id, notes || null, userId]);
    const cashRegister = result.rows[0];

    // Crear balances iniciales por método de pago
    let totalOpening = 0;
    for (const balance of opening_balances) {
      if (NON_ASSIGNABLE_METHODS.includes(balance.payment_method)) {
        throw new Error(`El método ${balance.payment_method} no se puede asignar como saldo inicial de la caja`);
      }
      if (!OPENING_PAYMENT_METHODS.includes(balance.payment_method)) {
        throw new Error(`Método de pago inválido: ${balance.payment_method}`);
      }

      const amount = parseFloat(balance.amount) || 0;
      totalOpening += amount;

      await client.query(`
        INSERT INTO cash_register_balances (
          cash_register_id, payment_method, opening_amount,
          sales_amount, expenses_amount, expected_amount,
          status, user_id_registration
        ) VALUES ($1, $2, $3, 0, 0, $3, 'active', $4)
      `, [cashRegister.id, balance.payment_method, amount, userId]);
    }

    // Asegurar que al menos EFECTIVO exista
    const hasEfectivo = opening_balances.some(b => b.payment_method === 'EFECTIVO');
    if (!hasEfectivo) {
      await client.query(`
        INSERT INTO cash_register_balances (
          cash_register_id, payment_method, opening_amount,
          sales_amount, expenses_amount, expected_amount,
          status, user_id_registration
        ) VALUES ($1, 'EFECTIVO', 0, 0, 0, 0, 'active', $2)
      `, [cashRegister.id, userId]);
    }

    // Actualizar total esperado inicial
    await client.query(`
      UPDATE cash_registers
      SET total_expected = $2
      WHERE id = $1
    `, [cashRegister.id, totalOpening]);

    await client.query('COMMIT');

    // Retornar caja con balances
    return await getById(cashRegister.id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener caja por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      cr.*,
      u.full_name AS user_name,
      u.phone AS user_phone,
      au.full_name AS approved_by_name,
      (
        SELECT json_agg(json_build_object(
          'id', crb.id,
          'payment_method', crb.payment_method,
          'opening_amount', crb.opening_amount,
          'sales_amount', crb.sales_amount,
          'expenses_amount', crb.expenses_amount,
          'expected_amount', crb.expected_amount,
          'actual_amount', crb.actual_amount,
          'difference', crb.difference
        ) ORDER BY crb.payment_method)
        FROM cash_register_balances crb
        WHERE crb.cash_register_id = cr.id AND crb.status = 'active'
      ) AS balances,
      (
        SELECT json_agg(json_build_object(
          'id', cre.id,
          'category_id', cre.category_id,
          'category_name', ec.name,
          'payment_method', cre.payment_method,
          'amount', cre.amount,
          'description', cre.description,
          'voucher_path', cre.voucher_path,
          'expense_date', cre.expense_date
        ) ORDER BY cre.expense_date DESC)
        FROM cash_register_expenses cre
        JOIN expense_categories ec ON cre.category_id = ec.id
        WHERE cre.cash_register_id = cr.id AND cre.status = 'active'
      ) AS expenses,
      (
        SELECT json_agg(json_build_object(
          'id', cro.id,
          'observation_type', cro.observation_type,
          'message', cro.message,
          'created_by', cro.created_by,
          'created_by_name', ou.full_name,
          'created_at', cro.created_at
        ) ORDER BY cro.created_at DESC)
        FROM cash_register_observations cro
        JOIN users ou ON cro.created_by = ou.id
        WHERE cro.cash_register_id = cr.id AND cro.status = 'active'
      ) AS observations,
      (
        SELECT json_agg(json_build_object(
          'id', cct.id,
          'customer_id', cct.customer_id,
          'customer_name', cust_user.full_name,
          'customer_phone', cust_user.phone,
          'customer_address', cust.address,
          'amount', cct.amount,
          'payment_method', cct.payment_method,
          'origin', cct.origin,
          'previous_debt', cct.previous_debt,
          'new_debt', cct.new_debt,
          'voucher_path', cct.voucher_path,
          'collection_date', cct.collection_date
        ) ORDER BY cct.collection_date DESC)
        FROM customer_credit_transactions cct
        JOIN customers cust ON cct.customer_id = cust.id
        JOIN users cust_user ON cust.user_id = cust_user.id
        WHERE cct.collected_by = cr.user_id
          AND cct.transaction_type = 'ABONO'
          AND cct.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL')
          AND cct.status = 'active'
          AND cct.collection_date >= cr.open_time
          AND (cr.close_time IS NULL OR cct.collection_date <= cr.close_time)
      ) AS credit_collections
    FROM cash_registers cr
    JOIN users u ON cr.user_id = u.id
    LEFT JOIN users au ON cr.approved_by = au.id
    WHERE cr.id = $1 AND cr.status = 'active'
  `;
  const result = await pool.query(query, [id]);
  return attachServiceIncomes(result.rows[0] || null);
};

/**
 * Registrar venta en caja (llamado desde entrega de pedido)
 */
const registerSale = async (cashRegisterId, paymentMethod, amount, orderId, client = null) => {
  const conn = client || pool;

  // Actualizar balance del método de pago
  const updateBalanceQuery = `
    UPDATE cash_register_balances
    SET sales_amount = sales_amount + $3,
        expected_amount = opening_amount + sales_amount + $3 - expenses_amount
    WHERE cash_register_id = $1 AND payment_method = $2
    RETURNING *
  `;

  let result = await conn.query(updateBalanceQuery, [cashRegisterId, paymentMethod, amount]);

  // Si no existe el método de pago, crearlo
  if (result.rows.length === 0) {
    await conn.query(`
      INSERT INTO cash_register_balances (
        cash_register_id, payment_method, opening_amount,
        sales_amount, expenses_amount, expected_amount, status
      ) VALUES ($1, $2, 0, $3, 0, $3, 'active')
    `, [cashRegisterId, paymentMethod, amount]);
  }

  // Actualizar totales de la caja
  await conn.query(`
    UPDATE cash_registers
    SET total_sales = total_sales + $2,
        total_expected = total_expected + $2,
        orders_count = orders_count + 1
    WHERE id = $1
  `, [cashRegisterId, amount]);

  // Vincular pedido a la caja
  if (orderId) {
    await conn.query(`
      UPDATE orders SET cash_register_id = $1 WHERE id = $2
    `, [cashRegisterId, orderId]);
  }

  return true;
};

/**
 * Registrar cobro de crédito en caja (llamado desde cobro de crédito)
 * Similar a registerSale pero para cobros de deudas
 */
const registerCreditCollection = async (cashRegisterId, paymentMethod, amount, client = null) => {
  const conn = client || pool;

  // Actualizar balance del método de pago (los cobros de crédito suman al esperado)
  const updateBalanceQuery = `
    UPDATE cash_register_balances
    SET sales_amount = sales_amount + $3,
        expected_amount = opening_amount + sales_amount + $3 - expenses_amount
    WHERE cash_register_id = $1 AND payment_method = $2
    RETURNING *
  `;

  let result = await conn.query(updateBalanceQuery, [cashRegisterId, paymentMethod, amount]);

  // Si no existe el método de pago, crearlo
  if (result.rows.length === 0) {
    await conn.query(`
      INSERT INTO cash_register_balances (
        cash_register_id, payment_method, opening_amount,
        sales_amount, expenses_amount, expected_amount, status
      ) VALUES ($1, $2, 0, $3, 0, $3, 'active')
    `, [cashRegisterId, paymentMethod, amount]);
  }

  // Actualizar totales de la caja (los cobros de crédito se suman a total_sales y total_expected)
  await conn.query(`
    UPDATE cash_registers
    SET total_sales = total_sales + $2,
        total_expected = total_expected + $2
    WHERE id = $1
  `, [cashRegisterId, amount]);

  return true;
};

/**
 * Registrar gasto
 */
const registerExpense = async (data, userId) => {
  const {
    cash_register_id,
    category_id,
    payment_method = 'EFECTIVO',
    amount,
    description,
    voucher_path
  } = data;

  // Verificar que la caja esté abierta
  const cashRegister = await getById(cash_register_id);
  if (!cashRegister || cashRegister.register_status !== 'ABIERTA') {
    throw new Error('La caja no está abierta o no existe');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Crear registro de gasto
    const insertQuery = `
      INSERT INTO cash_register_expenses (
        cash_register_id, category_id, payment_method, amount,
        description, voucher_path, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
      RETURNING *
    `;
    const result = await client.query(insertQuery, [
      cash_register_id, category_id, payment_method, amount,
      description, voucher_path, userId
    ]);

    // Actualizar balance del método de pago
    await client.query(`
      UPDATE cash_register_balances
      SET expenses_amount = expenses_amount + $3,
          expected_amount = opening_amount + sales_amount - expenses_amount - $3
      WHERE cash_register_id = $1 AND payment_method = $2
    `, [cash_register_id, payment_method, amount]);

    // Actualizar totales de la caja
    await client.query(`
      UPDATE cash_registers
      SET total_expenses = total_expenses + $2,
          total_expected = total_expected - $2
      WHERE id = $1
    `, [cash_register_id, amount]);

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
 * Cerrar caja con montos reales
 */
const closeRegister = async (id, closingData, userId) => {
  const { actual_balances = [], closing_notes } = closingData;

  const cashRegister = await getById(id);
  if (!cashRegister) {
    throw new Error('Caja no encontrada');
  }
  if (cashRegister.register_status !== 'ABIERTA') {
    throw new Error('La caja no está abierta');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    let totalActual = 0;
    let totalExpected = 0;

    // Actualizar cada balance con el monto real
    for (const balance of actual_balances) {
      const actualAmount = parseFloat(balance.actual_amount) || 0;
      totalActual += actualAmount;

      const updateQuery = `
        UPDATE cash_register_balances
        SET actual_amount = $3,
            difference = expected_amount - $3,
            user_id_modification = $4,
            date_time_modification = NOW()
        WHERE cash_register_id = $1 AND payment_method = $2
        RETURNING expected_amount
      `;
      const result = await client.query(updateQuery, [
        id, balance.payment_method, actualAmount, userId
      ]);

      if (result.rows[0]) {
        totalExpected += parseFloat(result.rows[0].expected_amount) || 0;
      }
    }

    // Determinar estado según diferencia
    const totalDifference = totalExpected - totalActual;
    const newStatus = Math.abs(totalDifference) < 0.01 ? 'CERRADA' : 'PENDIENTE_APROBACION';

    // Actualizar caja
    await client.query(`
      UPDATE cash_registers
      SET register_status = $2,
          close_time = NOW(),
          total_actual = $3,
          total_difference = $4,
          closing_notes = $5,
          user_id_modification = $6,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, newStatus, totalActual, totalDifference, closing_notes, userId]);

    await client.query('COMMIT');

    return await getById(id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Aprobar caja (gerente/base)
 */
const approveRegister = async (id, approvalData, userId) => {
  const { approval_notes } = approvalData;

  const cashRegister = await getById(id);
  if (!cashRegister) {
    throw new Error('Caja no encontrada');
  }
  if (!['CERRADA', 'PENDIENTE_APROBACION', 'OBSERVADA'].includes(cashRegister.register_status)) {
    throw new Error('La caja debe estar cerrada, pendiente de aprobacion u observada');
  }

  const query = `
    UPDATE cash_registers
    SET register_status = 'APROBADA',
        approved_by = $2,
        approved_at = NOW(),
        approval_notes = $3,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;
  await pool.query(query, [id, userId, approval_notes]);

  return await getById(id);
};

/**
 * Observar caja (gerente/base)
 */
const observeRegister = async (id, observationData, userId) => {
  const { observation_message } = observationData;

  const cashRegister = await getById(id);
  if (!cashRegister) {
    throw new Error('Caja no encontrada');
  }
  if (!['CERRADA', 'PENDIENTE_APROBACION'].includes(cashRegister.register_status)) {
    throw new Error('La caja debe estar cerrada o pendiente de aprobación');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Actualizar estado de caja
    await client.query(`
      UPDATE cash_registers
      SET register_status = 'OBSERVADA',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId]);

    // Crear observación
    await client.query(`
      INSERT INTO cash_register_observations (
        cash_register_id, observation_type, message, created_by, status
      ) VALUES ($1, 'OBSERVACION', $2, $3, 'active')
    `, [id, observation_message, userId]);

    await client.query('COMMIT');

    return await getById(id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Agregar justificación (motorizado)
 */
const addJustification = async (id, justificationData, userId) => {
  const { message } = justificationData;

  const cashRegister = await getById(id);
  if (!cashRegister) {
    throw new Error('Caja no encontrada');
  }
  if (cashRegister.register_status !== 'OBSERVADA') {
    throw new Error('Solo se pueden justificar cajas observadas');
  }
  if (cashRegister.user_id !== userId) {
    throw new Error('Solo el dueño de la caja puede agregar justificaciones');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Cambiar estado a pendiente de aprobación
    await client.query(`
      UPDATE cash_registers
      SET register_status = 'PENDIENTE_APROBACION',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId]);

    // Crear justificación
    await client.query(`
      INSERT INTO cash_register_observations (
        cash_register_id, observation_type, message, created_by, status
      ) VALUES ($1, 'JUSTIFICACION', $2, $3, 'active')
    `, [id, message, userId]);

    await client.query('COMMIT');

    return await getById(id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener todas las cajas con filtros
 */
const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    user_id,
    register_status,
    date_from,
    date_to,
    search
  } = filters;

  const offset = (page - 1) * limit;
  let whereClause = `WHERE cr.status = 'active'`;
  const params = [];
  let paramIndex = 1;

  if (user_id) {
    whereClause += ` AND cr.user_id = $${paramIndex++}`;
    params.push(user_id);
  }

  if (register_status) {
    whereClause += ` AND cr.register_status = $${paramIndex++}`;
    params.push(register_status);
  }

  if (date_from) {
    whereClause += ` AND cr.open_date >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND cr.open_date <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (search) {
    whereClause += ` AND (cr.register_number ILIKE $${paramIndex} OR u.full_name ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM cash_registers cr
    JOIN users u ON cr.user_id = u.id
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      cr.id, cr.register_number, cr.user_id, cr.open_date,
      cr.open_time, cr.close_time, cr.register_status,
      cr.total_expected, cr.total_actual, cr.total_difference,
      cr.total_sales, cr.total_expenses, cr.orders_count,
      u.full_name AS user_name,
      au.full_name AS approved_by_name
    FROM cash_registers cr
    JOIN users u ON cr.user_id = u.id
    LEFT JOIN users au ON cr.approved_by = au.id
    ${whereClause}
    ORDER BY cr.open_date DESC, cr.open_time DESC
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
 * Obtener historial de cajas de un usuario
 */
const getHistoryByUserId = async (userId, limit = 10) => {
  const query = `
    SELECT
      cr.id, cr.register_number, cr.open_date,
      cr.open_time, cr.close_time, cr.register_status,
      cr.total_expected, cr.total_actual, cr.total_difference,
      cr.total_sales, cr.total_expenses, cr.orders_count
    FROM cash_registers cr
    WHERE cr.user_id = $1 AND cr.status = 'active'
    ORDER BY cr.open_date DESC, cr.open_time DESC
    LIMIT $2
  `;
  const result = await pool.query(query, [userId, limit]);
  return result.rows;
};

/**
 * Obtener cajas pendientes de aprobación.
 * Toda caja cerrada espera la aprobación de Gerencia/Base, cuadre o no:
 *  - CERRADA              se cerró sin diferencia (cuadrada)
 *  - PENDIENTE_APROBACION se cerró con diferencia, o el repartidor ya justificó una observación
 * Las OBSERVADA no van aquí: esperan la justificación del repartidor.
 */
const getPendingApproval = async () => {
  const query = `
    SELECT
      cr.id, cr.register_number, cr.user_id, cr.open_date,
      cr.close_time, cr.register_status,
      cr.total_expected, cr.total_actual, cr.total_difference,
      u.full_name AS user_name
    FROM cash_registers cr
    JOIN users u ON cr.user_id = u.id
    WHERE cr.register_status IN ('PENDIENTE_APROBACION', 'CERRADA')
      AND cr.status = 'active'
    ORDER BY cr.close_time ASC NULLS LAST, cr.id ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener pedidos de una caja
 */
const getOrdersByCashRegister = async (cashRegisterId) => {
  const query = `
    SELECT
      o.id, o.order_number, o.order_status, o.total,
      o.payment_method, o.actual_payment_method,
      o.delivery_datetime,
      u.full_name AS customer_name,
      c.address AS customer_address
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE o.cash_register_id = $1 AND o.status = 1
    ORDER BY o.delivery_datetime DESC
  `;
  const result = await pool.query(query, [cashRegisterId]);
  return result.rows;
};

/**
 * Eliminar gasto (soft delete)
 */
const deleteExpense = async (expenseId, userId) => {
  // Obtener el gasto para revertir montos
  const expenseQuery = `
    SELECT * FROM cash_register_expenses WHERE id = $1 AND status = 'active'
  `;
  const expenseResult = await pool.query(expenseQuery, [expenseId]);
  const expense = expenseResult.rows[0];

  if (!expense) {
    throw new Error('Gasto no encontrado');
  }

  // Verificar que la caja esté abierta
  const cashRegister = await getById(expense.cash_register_id);
  if (!cashRegister || cashRegister.register_status !== 'ABIERTA') {
    throw new Error('Solo se pueden eliminar gastos de cajas abiertas');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Soft delete del gasto
    await client.query(`
      UPDATE cash_register_expenses
      SET status = 'deleted',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [expenseId, userId]);

    // Revertir en balance
    await client.query(`
      UPDATE cash_register_balances
      SET expenses_amount = expenses_amount - $3,
          expected_amount = opening_amount + sales_amount - expenses_amount + $3
      WHERE cash_register_id = $1 AND payment_method = $2
    `, [expense.cash_register_id, expense.payment_method, expense.amount]);

    // Revertir en caja
    await client.query(`
      UPDATE cash_registers
      SET total_expenses = total_expenses - $2,
          total_expected = total_expected + $2
      WHERE id = $1
    `, [expense.cash_register_id, expense.amount]);

    await client.query('COMMIT');

    return { success: true, message: 'Gasto eliminado exitosamente' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  getActiveByUserId,
  hasOpenRegister,
  requireOpenRegisterForCollection,
  openRegister,
  getById,
  registerSale,
  registerCreditCollection,
  registerExpense,
  closeRegister,
  approveRegister,
  observeRegister,
  addJustification,
  getAll,
  getHistoryByUserId,
  getPendingApproval,
  getOrdersByCashRegister,
  deleteExpense,
  PAYMENT_METHODS,
  OPENING_PAYMENT_METHODS
};
