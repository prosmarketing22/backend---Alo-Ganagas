const pool = require('../config/db');

/**
 * Obtener todos los proveedores con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, status, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      id,
      ruc,
      business_name,
      trade_name,
      address,
      phone,
      email,
      contact_person,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM suppliers
    WHERE status != 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND status = $${paramIndex++}`;
    params.push(status);
  }

  if (search) {
    query += ` AND (ruc ILIKE $${paramIndex} OR business_name ILIKE $${paramIndex} OR trade_name ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY id DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener proveedor por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      id,
      ruc,
      business_name,
      trade_name,
      address,
      phone,
      email,
      contact_person,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM suppliers
    WHERE id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener proveedor por RUC
 */
const getByRuc = async (ruc) => {
  const query = `
    SELECT
      id,
      ruc,
      business_name,
      trade_name,
      address,
      phone,
      email,
      contact_person,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM suppliers
    WHERE ruc = $1
  `;
  const result = await pool.query(query, [ruc]);
  return result.rows[0] || null;
};

/**
 * Crear proveedor
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO suppliers (
      ruc, business_name, trade_name, address, phone, email,
      contact_person, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING id, ruc, business_name, trade_name, address, phone, email,
              contact_person, status, (status = 'active') AS is_active, date_time_registration
  `;
  const values = [
    data.ruc || null,
    data.business_name,
    data.trade_name || null,
    data.address || null,
    data.phone || null,
    data.email ? data.email.toLowerCase().trim() : null,
    data.contact_person || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar proveedor
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.ruc !== undefined) {
    fields.push(`ruc = $${paramIndex++}`);
    values.push(data.ruc || null);
  }
  if (data.business_name !== undefined) {
    fields.push(`business_name = $${paramIndex++}`);
    values.push(data.business_name);
  }
  if (data.trade_name !== undefined) {
    fields.push(`trade_name = $${paramIndex++}`);
    values.push(data.trade_name || null);
  }
  if (data.address !== undefined) {
    fields.push(`address = $${paramIndex++}`);
    values.push(data.address || null);
  }
  if (data.phone !== undefined) {
    fields.push(`phone = $${paramIndex++}`);
    values.push(data.phone || null);
  }
  if (data.email !== undefined) {
    fields.push(`email = $${paramIndex++}`);
    values.push(data.email ? data.email.toLowerCase().trim() : null);
  }
  if (data.contact_person !== undefined) {
    fields.push(`contact_person = $${paramIndex++}`);
    values.push(data.contact_person || null);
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
    UPDATE suppliers
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, ruc, business_name, trade_name, address, phone, email,
              contact_person, status, (status = 'active') AS is_active
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar proveedor (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE suppliers
    SET status = 'deleted',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND status != 'deleted'
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

module.exports = {
  getAll,
  getById,
  getByRuc,
  create,
  update,
  remove
};
