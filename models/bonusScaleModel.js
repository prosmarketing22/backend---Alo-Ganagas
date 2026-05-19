const pool = require('../config/db');

/**
 * Obtener todas las escalas de bonos
 */
const getAll = async ({ brand_id, status } = {}) => {
  let query = `
    SELECT
      sbs.id,
      sbs.brand_id,
      sbs.min_price,
      sbs.max_price,
      sbs.bonus_amount,
      sbs.status,
      sbs.date_time_registration,
      b.name as brand_name
    FROM startup_bonus_scales sbs
    LEFT JOIN brands b ON sbs.brand_id = b.id
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (brand_id) {
    query += ` AND sbs.brand_id = $${paramIndex++}`;
    params.push(brand_id);
  }

  if (status) {
    query += ` AND sbs.status = $${paramIndex++}`;
    params.push(status);
  }

  query += ` ORDER BY sbs.min_price DESC`;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener escala por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      sbs.id,
      sbs.brand_id,
      sbs.min_price,
      sbs.max_price,
      sbs.bonus_amount,
      sbs.status,
      sbs.date_time_registration,
      b.name as brand_name
    FROM startup_bonus_scales sbs
    LEFT JOIN brands b ON sbs.brand_id = b.id
    WHERE sbs.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener bono según precio
 */
const getBonusByPrice = async (price, brandId = null) => {
  let query = `
    SELECT bonus_amount
    FROM startup_bonus_scales
    WHERE status = 'active'
      AND $1 >= min_price
      AND $1 <= max_price
  `;
  const params = [price];

  if (brandId) {
    query += ` AND (brand_id = $2 OR brand_id IS NULL)`;
    params.push(brandId);
    query += ` ORDER BY brand_id DESC NULLS LAST LIMIT 1`;
  } else {
    query += ` AND brand_id IS NULL LIMIT 1`;
  }

  const result = await pool.query(query, params);
  return result.rows[0]?.bonus_amount || 0;
};

/**
 * Crear escala de bono
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO startup_bonus_scales (
      brand_id, min_price, max_price, bonus_amount, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, 'active', $5)
    RETURNING *
  `;
  const result = await pool.query(query, [
    data.brand_id || null,
    data.min_price,
    data.max_price,
    data.bonus_amount,
    userId
  ]);
  return result.rows[0];
};

/**
 * Actualizar escala de bono
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.brand_id !== undefined) {
    fields.push(`brand_id = $${paramIndex++}`);
    values.push(data.brand_id);
  }

  if (data.min_price !== undefined) {
    fields.push(`min_price = $${paramIndex++}`);
    values.push(data.min_price);
  }

  if (data.max_price !== undefined) {
    fields.push(`max_price = $${paramIndex++}`);
    values.push(data.max_price);
  }

  if (data.bonus_amount !== undefined) {
    fields.push(`bonus_amount = $${paramIndex++}`);
    values.push(data.bonus_amount);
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
    UPDATE startup_bonus_scales
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING *
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar escala de bono (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE startup_bonus_scales
    SET status = 'inactive',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

module.exports = {
  getAll,
  getById,
  getBonusByPrice,
  create,
  update,
  remove
};
