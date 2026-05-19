const pool = require('../config/db');

/**
 * Obtener historial de ventas con filtros y paginación
 */
const getHistory = async (filters = {}) => {
  const {
    page = 1,
    limit = 20,
    date_from,
    date_to,
    customer_id,
    deliverer_id,
    payment_method,
    order_status,
    search
  } = filters;

  const offset = (page - 1) * limit;
  let query = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.order_datetime,
      o.delivery_datetime,
      o.subtotal,
      o.discount,
      o.ganagas_balance_used,
      o.total,
      o.payment_method,
      o.actual_payment_method,
      o.mixed_payment_details,
      o.amount_paid,
      o.change_amount,
      o.is_credit,
      CASE
        WHEN o.order_status = 'ENTREGADO' THEN 'paid'
        WHEN o.order_status = 'CANCELADO' THEN 'cancelled'
        ELSE 'pending'
      END as payment_status,
      c.id as customer_id,
      u.full_name as customer_name,
      u.phone as customer_phone,
      cust.dni as customer_dni,
      cust.customer_type,
      o.deliverer_id,
      d.full_name as deliverer_name,
      o.delivery_address,
      o.notes
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.status = 1
  `;
  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND DATE(o.order_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND DATE(o.order_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (customer_id) {
    query += ` AND o.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (deliverer_id) {
    query += ` AND o.deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  if (payment_method) {
    query += ` AND o.payment_method = $${paramIndex++}`;
    params.push(payment_method);
  }

  if (order_status) {
    query += ` AND o.order_status = $${paramIndex++}`;
    params.push(order_status);
  }

  if (search) {
    query += ` AND (
      o.order_number ILIKE $${paramIndex}
      OR u.full_name ILIKE $${paramIndex}
      OR u.phone ILIKE $${paramIndex}
      OR cust.dni ILIKE $${paramIndex}
      OR o.delivery_address ILIKE $${paramIndex}
      OR d.full_name ILIKE $${paramIndex}
      OR CAST(o.total AS TEXT) ILIKE $${paramIndex}
      OR EXISTS (
        SELECT 1 FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1
        AND p.name ILIKE $${paramIndex}
      )
    )`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY o.order_datetime DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener resumen de cobros por período
 */
const getSummary = async (filters = {}) => {
  const { date_from, date_to, deliverer_id, payment_method } = filters;

  let query = `
    SELECT
      COUNT(*) as total_orders,
      COUNT(CASE WHEN order_status = 'ENTREGADO' THEN 1 END) as delivered_orders,
      COUNT(CASE WHEN order_status = 'CANCELADO' THEN 1 END) as cancelled_orders,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN total ELSE 0 END), 0) as total_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN subtotal ELSE 0 END), 0) as total_subtotal,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN discount ELSE 0 END), 0) as total_discount,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN ganagas_balance_used ELSE 0 END), 0) as total_ganagas_used,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'EFECTIVO' THEN total ELSE 0 END), 0) as cash_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'YAPE' THEN total ELSE 0 END), 0) as yape_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'PLIN' THEN total ELSE 0 END), 0) as plin_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'TRANSFERENCIA' THEN total ELSE 0 END), 0) as transfer_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND is_credit = true THEN total ELSE 0 END), 0) as credit_sales,
      COUNT(CASE WHEN order_status = 'ENTREGADO' AND is_credit = true THEN 1 END) as credit_orders
    FROM orders
    WHERE status = 1
  `;
  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND DATE(order_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND DATE(order_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (deliverer_id) {
    query += ` AND deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  if (payment_method) {
    query += ` AND payment_method = $${paramIndex++}`;
    params.push(payment_method);
  }

  const result = await pool.query(query, params);
  return result.rows[0];
};

/**
 * Obtener detalle de una venta (pedido) con sus items
 */
const getDetailById = async (orderId) => {
  const orderQuery = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.order_datetime,
      o.confirmation_datetime,
      o.assignment_datetime,
      o.in_transit_datetime,
      o.delivery_datetime,
      o.subtotal,
      o.discount,
      o.ganagas_balance_used,
      o.total,
      o.payment_method,
      o.amount_paid,
      o.change_amount,
      o.is_credit,
      c.id as customer_id,
      u.full_name as customer_name,
      u.phone as customer_phone,
      u.email as customer_email,
      cust.dni as customer_dni,
      cust.customer_type,
      cust.address as customer_address,
      o.deliverer_id,
      d.full_name as deliverer_name,
      d.phone as deliverer_phone,
      o.delivery_address,
      o.delivery_reference,
      o.notes
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.id = $1 AND o.status = 1
  `;

  const detailsQuery = `
    SELECT
      od.id,
      od.product_id,
      p.code as product_code,
      p.name as product_name,
      p.product_type,
      p.balloon_type,
      b.name as brand_name,
      od.quantity,
      od.unit_price,
      od.subtotal,
      od.is_exchange,
      od.empty_received,
      od.notes
    FROM order_details od
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE od.order_id = $1 AND od.status = 1
    ORDER BY od.id ASC
  `;

  const orderResult = await pool.query(orderQuery, [orderId]);
  if (!orderResult.rows[0]) {
    return null;
  }

  const detailsResult = await pool.query(detailsQuery, [orderId]);

  return {
    ...orderResult.rows[0],
    items: detailsResult.rows
  };
};

/**
 * Obtener datos para exportar a Excel/CSV
 */
const getExportData = async (filters = {}) => {
  const { date_from, date_to, customer_id, deliverer_id, payment_method, order_status } = filters;

  let query = `
    SELECT
      o.order_number as "Nro Pedido",
      TO_CHAR(o.order_datetime, 'DD/MM/YYYY HH24:MI') as "Fecha Pedido",
      TO_CHAR(o.delivery_datetime, 'DD/MM/YYYY HH24:MI') as "Fecha Entrega",
      o.order_status as "Estado",
      u.full_name as "Cliente",
      cust.dni as "DNI",
      u.phone as "Teléfono",
      d.full_name as "Repartidor",
      o.subtotal as "Subtotal",
      o.discount as "Descuento",
      o.ganagas_balance_used as "Ganagas Usados",
      o.total as "Total",
      COALESCE(o.actual_payment_method, o.payment_method::text) as "Método Pago",
      CASE
        WHEN COALESCE(o.actual_payment_method, o.payment_method::text) = 'MIXTO' AND o.mixed_payment_details IS NOT NULL THEN
          (SELECT string_agg(elem->>'method' || ': S/' || (elem->>'amount')::text, ' + ')
           FROM jsonb_array_elements(o.mixed_payment_details::jsonb) elem)
        ELSE NULL
      END as "Detalle Pago Mixto",
      CASE WHEN o.is_credit THEN 'SI' ELSE 'NO' END as "Es Crédito",
      o.delivery_address as "Dirección"
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.status = 1
  `;
  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND DATE(o.order_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND DATE(o.order_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (customer_id) {
    query += ` AND o.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (deliverer_id) {
    query += ` AND o.deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  if (payment_method) {
    query += ` AND o.payment_method = $${paramIndex++}`;
    params.push(payment_method);
  }

  if (order_status) {
    query += ` AND o.order_status = $${paramIndex++}`;
    params.push(order_status);
  }

  query += ` ORDER BY o.order_datetime DESC`;

  const result = await pool.query(query, params);
  return result.rows;
};

module.exports = {
  getHistory,
  getSummary,
  getDetailById,
  getExportData
};
