const pool = require('../config/db');

/**
 * Obtener todos los roles con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, status, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      r.id,
      r.name,
      r.code,
      r.description,
      r.status,
      r.date_time_registration,
      (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users_count
    FROM roles r
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND r.status = $${paramIndex++}`;
    params.push(status);
  }

  if (search) {
    query += ` AND (r.name ILIKE $${paramIndex} OR r.code ILIKE $${paramIndex} OR r.description ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  // Count total
  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM').replace(/\(SELECT COUNT.*?\) AS users_count,?/g, '');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Add pagination
  query += ` ORDER BY r.id ASC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener todos los roles (sin paginación - para selects)
 */
const getAllSimple = async () => {
  const query = `
    SELECT id, name, code, description, status
    FROM roles
    WHERE status = 'active'
    ORDER BY name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener rol por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      r.id,
      r.name,
      r.code,
      r.description,
      r.status,
      r.user_id_registration,
      r.date_time_registration,
      r.user_id_modification,
      r.date_time_modification
    FROM roles r
    WHERE r.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener rol por código
 */
const getByCode = async (code) => {
  const query = `SELECT * FROM roles WHERE code = $1`;
  const result = await pool.query(query, [code]);
  return result.rows[0] || null;
};

/**
 * Crear rol
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO roles (name, code, description, status, user_id_registration)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id, name, code, description, status, date_time_registration
  `;
  const values = [
    data.name,
    data.code.toUpperCase(),
    data.description || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar rol
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.code !== undefined) {
    fields.push(`code = $${paramIndex++}`);
    values.push(data.code.toUpperCase());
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
    UPDATE roles
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, name, code, description, status
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar rol (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE roles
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
 * Verificar si el rol tiene usuarios asignados
 */
const hasUsers = async (id) => {
  const query = `SELECT COUNT(*) FROM users WHERE role_id = $1 AND status = 'active'`;
  const result = await pool.query(query, [id]);
  return parseInt(result.rows[0].count) > 0;
};

module.exports = {
  getAll,
  getAllSimple,
  getById,
  getByCode,
  create,
  update,
  remove,
  hasUsers
};
