const pool = require('../config/db');

/**
 * Obtener todas las configuraciones con paginacion y filtros
 * Por defecto solo devuelve configuraciones activas
 */
const getAll = async ({ page = 1, limit = 10, status = 'active', search, includeInactive = false }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      id,
      key,
      value,
      description,
      status,
      date_time_registration,
      date_time_modification
    FROM configurations
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  // Por defecto filtra por status='active', a menos que se pida incluir inactivas
  if (!includeInactive && status) {
    query += ` AND status = $${paramIndex++}`;
    params.push(status);
  }

  if (search) {
    query += ` AND (key ILIKE $${paramIndex} OR value ILIKE $${paramIndex} OR description ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY id ASC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener todas las configuraciones activas (sin paginación)
 */
const getAllSimple = async () => {
  const query = `
    SELECT id, key, value, description, status
    FROM configurations
    WHERE status = 'active'
    ORDER BY key ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener configuración por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      id,
      key,
      value,
      description,
      status,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM configurations
    WHERE id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener configuración por key
 */
const getByKey = async (key) => {
  const query = `
    SELECT
      id,
      key,
      value,
      description,
      status,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM configurations
    WHERE key = $1
  `;
  const result = await pool.query(query, [key]);
  return result.rows[0] || null;
};

/**
 * Obtener solo el value de una configuración por key
 */
const getValue = async (key) => {
  const query = `SELECT value FROM configurations WHERE key = $1 AND status = 'active'`;
  const result = await pool.query(query, [key]);
  return result.rows[0]?.value || null;
};

/**
 * Crear configuración
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO configurations (key, value, description, status, user_id_registration)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, key, value, description, status, date_time_registration
  `;
  const values = [
    data.key,
    data.value,
    data.description || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar configuración por ID
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.key !== undefined) {
    fields.push(`key = $${paramIndex++}`);
    values.push(data.key);
  }
  if (data.value !== undefined) {
    fields.push(`value = $${paramIndex++}`);
    values.push(data.value);
  }
  if (data.description !== undefined) {
    fields.push(`description = $${paramIndex++}`);
    values.push(data.description);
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
    UPDATE configurations
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, key, value, description, status
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Actualizar configuración por key
 */
const updateByKey = async (key, value, userId) => {
  const query = `
    UPDATE configurations
    SET value = $1,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE key = $3
    RETURNING id, key, value, description, status
  `;
  const result = await pool.query(query, [value, userId, key]);
  return result.rows[0] || null;
};

/**
 * Eliminar configuración (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE configurations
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
  getAllSimple,
  getById,
  getByKey,
  getValue,
  create,
  update,
  updateByKey,
  remove
};
