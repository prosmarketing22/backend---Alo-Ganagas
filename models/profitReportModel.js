const pool = require('../config/db');

/**
 * Reporte de utilidad por producto
 */
const getByProduct = async (filters = {}) => {
  const {
    date_from,
    date_to,
    product_id,
    brand_id,
    product_type,
    page = 1,
    limit = 20
  } = filters;

  const offset = (page - 1) * limit;
  let query = `
    SELECT
      p.id AS product_id,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      b.name AS brand_name,
      p.cost AS current_cost,
      p.sale_price AS current_price,
      SUM(od.quantity) AS total_quantity_sold,
      SUM(od.subtotal) AS total_revenue,
      SUM(od.unit_cost * od.quantity) AS total_cost,
      SUM(od.profit) AS total_profit,
      CASE
        WHEN SUM(od.subtotal) > 0
        THEN ROUND((SUM(od.profit) / SUM(od.subtotal) * 100)::numeric, 2)
        ELSE 0
      END AS profit_margin_percent,
      COUNT(DISTINCT od.order_id) AS order_count
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
      AND p.status <> 'deleted'
  `;

  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND o.delivery_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND o.delivery_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (product_id) {
    query += ` AND p.id = $${paramIndex++}`;
    params.push(product_id);
  }

  if (brand_id) {
    query += ` AND p.brand_id = $${paramIndex++}`;
    params.push(brand_id);
  }

  if (product_type) {
    query += ` AND p.product_type = $${paramIndex++}`;
    params.push(product_type);
  }

  // Count query for pagination
  const countQuery = `
    SELECT COUNT(DISTINCT p.id) as count
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
      AND p.status <> 'deleted'
      ${date_from ? `AND o.delivery_datetime >= $1` : ''}
      ${date_to ? `AND o.delivery_datetime <= $${date_from ? 2 : 1}` : ''}
      ${product_id ? `AND p.id = $${(date_from ? 1 : 0) + (date_to ? 1 : 0) + 1}` : ''}
      ${brand_id ? `AND p.brand_id = $${(date_from ? 1 : 0) + (date_to ? 1 : 0) + (product_id ? 1 : 0) + 1}` : ''}
      ${product_type ? `AND p.product_type = $${(date_from ? 1 : 0) + (date_to ? 1 : 0) + (product_id ? 1 : 0) + (brand_id ? 1 : 0) + 1}` : ''}
  `;

  query += `
    GROUP BY p.id, p.code, p.name, p.product_type, b.name, p.cost, p.sale_price
    ORDER BY total_profit DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  // Get count with same filters
  const countParams = params.slice(0, -2);
  const countResult = await pool.query(countQuery, countParams);
  const total = parseInt(countResult.rows[0]?.count || 0);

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
 * Reporte de utilidad por marca
 */
const getByBrand = async (filters = {}) => {
  const { date_from, date_to } = filters;

  let query = `
    SELECT
      b.id AS brand_id,
      b.name AS brand_name,
      COUNT(DISTINCT p.id) AS product_count,
      SUM(od.quantity) AS total_quantity_sold,
      SUM(od.subtotal) AS total_revenue,
      SUM(od.unit_cost * od.quantity) AS total_cost,
      SUM(od.profit) AS total_profit,
      CASE
        WHEN SUM(od.subtotal) > 0
        THEN ROUND((SUM(od.profit) / SUM(od.subtotal) * 100)::numeric, 2)
        ELSE 0
      END AS profit_margin_percent
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
      AND p.status <> 'deleted'
  `;

  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND o.delivery_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND o.delivery_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  query += `
    GROUP BY b.id, b.name
    ORDER BY total_profit DESC
  `;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Reporte de utilidad por tipo de producto (BALON_GAS, BIDON_AGUA, ACCESORIO)
 */
const getByProductType = async (filters = {}) => {
  const { date_from, date_to } = filters;

  let query = `
    SELECT
      p.product_type,
      COUNT(DISTINCT p.id) AS product_count,
      SUM(od.quantity) AS total_quantity_sold,
      SUM(od.subtotal) AS total_revenue,
      SUM(od.unit_cost * od.quantity) AS total_cost,
      SUM(od.profit) AS total_profit,
      CASE
        WHEN SUM(od.subtotal) > 0
        THEN ROUND((SUM(od.profit) / SUM(od.subtotal) * 100)::numeric, 2)
        ELSE 0
      END AS profit_margin_percent
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    JOIN products p ON od.product_id = p.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
      AND p.status <> 'deleted'
  `;

  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND o.delivery_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND o.delivery_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  query += `
    GROUP BY p.product_type
    ORDER BY total_profit DESC
  `;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Resumen general de utilidades
 */
const getSummary = async (filters = {}) => {
  const { date_from, date_to } = filters;

  let query = `
    SELECT
      COALESCE(SUM(od.subtotal), 0) AS total_revenue,
      COALESCE(SUM(od.unit_cost * od.quantity), 0) AS total_cost,
      COALESCE(SUM(od.profit), 0) AS total_profit,
      CASE
        WHEN SUM(od.subtotal) > 0
        THEN ROUND((SUM(od.profit) / SUM(od.subtotal) * 100)::numeric, 2)
        ELSE 0
      END AS profit_margin_percent,
      COUNT(DISTINCT od.order_id) AS order_count,
      COALESCE(SUM(od.quantity), 0) AS total_units_sold,
      COUNT(DISTINCT od.product_id) AS products_sold
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
  `;

  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND o.delivery_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND o.delivery_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  const result = await pool.query(query, params);
  return result.rows[0];
};

module.exports = {
  getByProduct,
  getByBrand,
  getByProductType,
  getSummary
};
