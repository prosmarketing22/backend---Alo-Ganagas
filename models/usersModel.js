const pool = require('../config/db');

/**
 * Obtener todos los usuarios con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, status, role_id, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.role_id,
      u.birth_date,
      u.last_login,
      u.status,
      u.date_time_registration,
      r.name AS role_name,
      r.code AS role_code
    FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND u.status = $${paramIndex++}`;
    params.push(status);
  }

  if (role_id) {
    query += ` AND u.role_id = $${paramIndex++}`;
    params.push(role_id);
  }

  if (search) {
    query += ` AND (u.full_name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex} OR u.phone ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  // Count total
  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Add pagination
  query += ` ORDER BY u.id DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener usuario por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.role_id,
      u.birth_date,
      u.last_login,
      u.failed_login_attempts,
      u.locked_until,
      u.status,
      u.user_id_registration,
      u.date_time_registration,
      u.user_id_modification,
      u.date_time_modification,
      r.name AS role_name,
      r.code AS role_code
    FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE u.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener usuario por email
 */
const getByEmail = async (email) => {
  const query = `SELECT * FROM users WHERE email = $1`;
  const result = await pool.query(query, [email]);
  return result.rows[0] || null;
};

/**
 * Crear usuario
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO users (
      full_name, email, phone, password, role_id, birth_date,
      status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id, full_name, email, phone, role_id, birth_date, status, date_time_registration
  `;
  const values = [
    data.full_name,
    data.email.toLowerCase().trim(),
    data.phone || null,
    data.password,
    data.role_id,
    data.birth_date || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar usuario
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.full_name !== undefined) {
    fields.push(`full_name = $${paramIndex++}`);
    values.push(data.full_name);
  }
  if (data.email !== undefined) {
    fields.push(`email = $${paramIndex++}`);
    values.push(data.email.toLowerCase().trim());
  }
  if (data.phone !== undefined) {
    fields.push(`phone = $${paramIndex++}`);
    values.push(data.phone);
  }
  if (data.password !== undefined) {
    fields.push(`password = $${paramIndex++}`);
    values.push(data.password);
  }
  if (data.role_id !== undefined) {
    fields.push(`role_id = $${paramIndex++}`);
    values.push(data.role_id);
  }
  if (data.birth_date !== undefined) {
    fields.push(`birth_date = $${paramIndex++}`);
    values.push(data.birth_date);
  }
  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }

  // Campos de auditoría
  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE users
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, full_name, email, phone, role_id, birth_date, status
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar usuario (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE users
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
 * Eliminar usuario permanentemente (hard delete)
 */
const hardDelete = async (id) => {
  const query = `DELETE FROM users WHERE id = $1 RETURNING id`;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Desbloquear cuenta de usuario
 */
const unlockAccount = async (id, userId) => {
  const query = `
    UPDATE users
    SET failed_login_attempts = 0,
        locked_until = NULL,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id, full_name, email
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

module.exports = {
  getAll,
  getById,
  getByEmail,
  create,
  update,
  remove,
  hardDelete,
  unlockAccount
};
