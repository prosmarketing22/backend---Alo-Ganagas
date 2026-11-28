const pool = require('../config/db');
const bcrypt = require('bcrypt');

/**
 * Obtener todos los colaboradores con paginación y filtros
 * @param {Object} params - Filtros de búsqueda
 * @returns {Promise<Object>} Colaboradores con paginación
 */
const getAll = async ({ page = 1, limit = 10, role_id, status, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.role_id,
      r.name as role_name,
      r.code as role_code,
      u.birth_date,
      u.status,
      (u.status = 'active') AS is_active,
      u.last_login,
      u.user_id_registration,
      u.date_time_registration,
      u.user_id_modification,
      u.date_time_modification
    FROM users u
    INNER JOIN roles r ON u.role_id = r.id
    WHERE u.role_id IN (1, 2, 3) AND u.status != 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (role_id) {
    query += ` AND u.role_id = $${paramIndex++}`;
    params.push(role_id);
  }

  if (status) {
    query += ` AND u.status = $${paramIndex++}`;
    params.push(status);
  }

  if (search) {
    query += ` AND (u.full_name ILIKE $${paramIndex} OR u.email ILIKE $${paramIndex} OR u.phone ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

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
 * Obtener colaborador por ID
 * @param {number} id - ID del colaborador
 * @returns {Promise<Object|null>} Colaborador o null
 */
const getById = async (id) => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.role_id,
      r.name as role_name,
      r.code as role_code,
      u.birth_date,
      u.status,
      (u.status = 'active') AS is_active,
      u.last_login,
      u.failed_login_attempts,
      u.locked_until,
      u.user_id_registration,
      u.date_time_registration,
      u.user_id_modification,
      u.date_time_modification
    FROM users u
    INNER JOIN roles r ON u.role_id = r.id
    WHERE u.id = $1 AND u.role_id IN (1, 2, 3) AND u.status != 'deleted'
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener colaborador por email
 * @param {string} email - Email del colaborador
 * @returns {Promise<Object|null>} Colaborador o null
 */
const getByEmail = async (email) => {
  const query = `
    SELECT id, email, role_id
    FROM users
    WHERE email = $1 AND role_id IN (1, 2, 3) AND status != 'deleted'
  `;
  const result = await pool.query(query, [email]);
  return result.rows[0] || null;
};

/**
 * Crear colaborador
 * @param {Object} data - Datos del colaborador
 * @param {number} userId - ID del usuario que registra
 * @returns {Promise<Object>} Colaborador creado
 */
const create = async (data, userId) => {
  const hashedPassword = await bcrypt.hash(data.password, 10);

  const query = `
    INSERT INTO users (
      full_name,
      email,
      phone,
      password,
      role_id,
      birth_date,
      status,
      user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id, full_name, email, phone, role_id, birth_date, status, (status = 'active') AS is_active, date_time_registration
  `;

  const values = [
    data.full_name,
    data.email,
    data.phone || null,
    hashedPassword,
    data.role_id,
    data.birth_date || null,
    data.status || 'active',
    userId
  ];

  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar colaborador
 * @param {number} id - ID del colaborador
 * @param {Object} data - Datos a actualizar
 * @param {number} userId - ID del usuario que modifica
 * @returns {Promise<Object|null>} Colaborador actualizado o null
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
    values.push(data.email);
  }
  if (data.phone !== undefined) {
    fields.push(`phone = $${paramIndex++}`);
    values.push(data.phone);
  }
  if (data.password !== undefined) {
    const hashedPassword = await bcrypt.hash(data.password, 10);
    fields.push(`password = $${paramIndex++}`);
    values.push(hashedPassword);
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

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE users
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex} AND role_id IN (1, 2, 3)
    RETURNING id, full_name, email, phone, role_id, birth_date, status, (status = 'active') AS is_active
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar colaborador (soft delete)
 * @param {number} id - ID del colaborador
 * @param {number} userId - ID del usuario que elimina
 * @returns {Promise<Object|null>} Colaborador eliminado o null
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE users
    SET status = 'deleted',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND role_id IN (1, 2, 3)
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

/**
 * Obtener solo repartidores activos
 * has_open_register indica si tiene caja abierta (requisito para ventas y cobranzas a su nombre)
 * @returns {Promise<Array>} Lista de repartidores
 */
const getDeliverymen = async () => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      u.status,
      EXISTS (
        SELECT 1 FROM cash_registers cr
        WHERE cr.user_id = u.id
          AND cr.register_status = 'ABIERTA'
          AND cr.status = 'active'
      ) AS has_open_register
    FROM users u
    WHERE u.role_id = 3 AND u.status = 'active'
    ORDER BY u.full_name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener cumpleaños del mes
 * @param {number} month - Mes (1-12)
 * @returns {Promise<Array>} Colaboradores con cumpleaños en el mes
 */
const getBirthdays = async (month) => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.email,
      u.phone,
      r.name as role_name,
      u.birth_date,
      EXTRACT(DAY FROM u.birth_date) as day
    FROM users u
    INNER JOIN roles r ON u.role_id = r.id
    WHERE u.role_id IN (1, 2, 3)
      AND u.status = 'active'
      AND EXTRACT(MONTH FROM u.birth_date) = $1
    ORDER BY EXTRACT(DAY FROM u.birth_date) ASC
  `;
  const result = await pool.query(query, [month]);
  return result.rows;
};

module.exports = {
  getAll,
  getById,
  getByEmail,
  create,
  update,
  remove,
  getDeliverymen,
  getBirthdays
};
