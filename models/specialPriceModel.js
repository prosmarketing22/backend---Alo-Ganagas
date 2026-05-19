const pool = require('../config/db');

/**
 * Obtener precios especiales de un cliente
 */
const getByCustomerId = async (customerId) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status,
      sp.date_time_registration,
      p.code as product_code,
      p.name as product_name,
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points,
      p.product_type,
      b.name as brand_name
    FROM special_prices sp
    JOIN products p ON sp.product_id = p.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE sp.customer_id = $1 AND sp.status = 'active' AND p.status <> 'deleted'
    ORDER BY p.name ASC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

/**
 * Obtener precio especial por cliente y producto
 */
const getByCustomerAndProduct = async (customerId, productId) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status
    FROM special_prices sp
    WHERE sp.customer_id = $1 AND sp.product_id = $2 AND sp.status = 'active'
  `;
  const result = await pool.query(query, [customerId, productId]);
  return result.rows[0] || null;
};

/**
 * Obtener precio especial por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status,
      sp.date_time_registration,
      p.name as product_name,
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points
    FROM special_prices sp
    JOIN products p ON sp.product_id = p.id
    WHERE sp.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Crear precio especial
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO special_prices (
      customer_id, product_id, price, special_points, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, 'active', $5)
    RETURNING *
  `;
  const result = await pool.query(query, [
    data.customer_id,
    data.product_id,
    data.price,
    data.special_points !== undefined ? data.special_points : null,
    userId
  ]);
  return result.rows[0];
};

/**
 * Actualizar precio especial
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.price !== undefined) {
    fields.push(`price = $${paramIndex++}`);
    values.push(data.price);
  }

  if (data.special_points !== undefined) {
    fields.push(`special_points = $${paramIndex++}`);
    values.push(data.special_points);
  }

  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE special_prices
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING *
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar precio especial (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE special_prices
    SET status = 'inactive',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

/**
 * Eliminar físicamente (para upsert)
 */
const hardDelete = async (customerId, productId) => {
  const query = `
    DELETE FROM special_prices
    WHERE customer_id = $1 AND product_id = $2
  `;
  await pool.query(query, [customerId, productId]);
};

/**
 * Crear o actualizar precio especial (upsert)
 */
const upsert = async (customerId, productId, price, specialPoints, userId) => {
  const query = `
    INSERT INTO special_prices (customer_id, product_id, price, special_points, user_id_registration)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (customer_id, product_id)
    DO UPDATE SET
      price = $3,
      special_points = $4,
      status = 'active',
      user_id_modification = $5,
      date_time_modification = NOW()
    RETURNING *
  `;
  const result = await pool.query(query, [customerId, productId, price, specialPoints, userId]);
  return result.rows[0];
};

/**
 * Obtener el precio y puntos aplicables para un cliente y producto
 * (precio/puntos especiales si existen, sino regulares del producto)
 */
const getApplicablePrice = async (customerId, productId) => {
  const query = `
    SELECT
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points,
      sp.price as special_price,
      sp.special_points,
      COALESCE(sp.price, p.sale_price) as applicable_price,
      COALESCE(sp.special_points, p.puntos_cliente) as applicable_points
    FROM products p
    LEFT JOIN special_prices sp ON sp.product_id = p.id
      AND sp.customer_id = $1
      AND sp.status = 'active'
    WHERE p.id = $2 AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [customerId, productId]);
  return result.rows[0] || null;
};

module.exports = {
  getByCustomerId,
  getByCustomerAndProduct,
  getById,
  create,
  update,
  remove,
  hardDelete,
  upsert,
  getApplicablePrice
};
