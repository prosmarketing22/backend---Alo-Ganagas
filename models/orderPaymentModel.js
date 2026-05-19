const pool = require('../config/db');

/**
 * Crear registro de pago en order_payments
 */
const create = async (paymentData, userId, client = null) => {
  const {
    order_id,
    payment_method,
    amount,
    voucher_path = null,
    fise_voucher_number = null,
    fise_signature_path = null,
    fise_dni = null
  } = paymentData;

  const query = `
    INSERT INTO order_payments (
      order_id, payment_method, amount, voucher_path,
      fise_voucher_number, fise_signature_path, fise_dni,
      status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8)
    RETURNING *
  `;

  const params = [
    order_id,
    payment_method,
    amount,
    voucher_path,
    fise_voucher_number,
    fise_signature_path,
    fise_dni,
    userId
  ];

  const db = client || pool;
  const result = await db.query(query, params);
  return result.rows[0];
};

/**
 * Crear múltiples registros de pago (pago mixto)
 */
const createMultiple = async (paymentsArray, userId, client = null) => {
  const createdPayments = [];

  for (const payment of paymentsArray) {
    const created = await create(payment, userId, client);
    createdPayments.push(created);
  }

  return createdPayments;
};

/**
 * Obtener pagos de un pedido
 */
const getByOrderId = async (orderId) => {
  const query = `
    SELECT
      op.id,
      op.order_id,
      op.payment_method,
      op.amount,
      op.voucher_path,
      op.fise_voucher_number,
      op.fise_signature_path,
      op.fise_dni,
      op.status,
      op.date_time_registration,
      u.full_name AS registered_by_name
    FROM order_payments op
    LEFT JOIN users u ON op.user_id_registration = u.id
    WHERE op.order_id = $1 AND op.status = 'active'
    ORDER BY op.date_time_registration ASC
  `;

  const result = await pool.query(query, [orderId]);
  return result.rows;
};

/**
 * Obtener pago por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      op.*,
      u.full_name AS registered_by_name
    FROM order_payments op
    LEFT JOIN users u ON op.user_id_registration = u.id
    WHERE op.id = $1
  `;

  const result = await pool.query(query, [id]);
  return result.rows[0];
};

/**
 * Actualizar pago
 */
const update = async (id, updateData, userId) => {
  const {
    payment_method,
    amount,
    voucher_path,
    fise_voucher_number,
    fise_signature_path,
    fise_dni
  } = updateData;

  const query = `
    UPDATE order_payments
    SET payment_method = COALESCE($2, payment_method),
        amount = COALESCE($3, amount),
        voucher_path = COALESCE($4, voucher_path),
        fise_voucher_number = COALESCE($5, fise_voucher_number),
        fise_signature_path = COALESCE($6, fise_signature_path),
        fise_dni = COALESCE($7, fise_dni),
        user_id_modification = $8,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;

  const result = await pool.query(query, [
    id,
    payment_method,
    amount,
    voucher_path,
    fise_voucher_number,
    fise_signature_path,
    fise_dni,
    userId
  ]);

  return result.rows[0];
};

/**
 * Eliminar pago (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE order_payments
    SET status = 'inactive',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;

  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

/**
 * Obtener resumen de pagos por método
 */
const getSummaryByMethod = async (dateFrom = null, dateTo = null) => {
  let whereClause = `WHERE op.status = 'active'`;
  const params = [];
  let paramIndex = 1;

  if (dateFrom) {
    whereClause += ` AND op.date_time_registration >= $${paramIndex++}`;
    params.push(dateFrom);
  }

  if (dateTo) {
    whereClause += ` AND op.date_time_registration <= $${paramIndex++}`;
    params.push(dateTo);
  }

  const query = `
    SELECT
      op.payment_method,
      COUNT(*) AS count,
      SUM(op.amount) AS total_amount
    FROM order_payments op
    ${whereClause}
    GROUP BY op.payment_method
    ORDER BY total_amount DESC
  `;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener pagos FISE con DNI
 */
const getFisePaymentsWithDni = async (dateFrom = null, dateTo = null) => {
  let whereClause = `WHERE op.status = 'active' AND op.payment_method IN ('FISE', 'VALE_FISE')`;
  const params = [];
  let paramIndex = 1;

  if (dateFrom) {
    whereClause += ` AND op.date_time_registration >= $${paramIndex++}`;
    params.push(dateFrom);
  }

  if (dateTo) {
    whereClause += ` AND op.date_time_registration <= $${paramIndex++}`;
    params.push(dateTo);
  }

  const query = `
    SELECT
      op.id,
      op.order_id,
      o.order_number,
      op.payment_method,
      op.amount,
      op.fise_dni,
      op.fise_voucher_number,
      op.fise_signature_path,
      op.date_time_registration,
      u.full_name AS customer_name,
      c.dni AS customer_dni
    FROM order_payments op
    JOIN orders o ON op.order_id = o.id
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    ${whereClause}
    ORDER BY op.date_time_registration DESC
  `;

  const result = await pool.query(query, params);
  return result.rows;
};

module.exports = {
  create,
  createMultiple,
  getByOrderId,
  getById,
  update,
  remove,
  getSummaryByMethod,
  getFisePaymentsWithDni
};
