const pool = require('../config/db');

/**
 * Estados de entidad
 * - active: visible y utilizable
 * - inactive: visible pero no utilizable, se puede reactivar
 * - deleted: eliminado lógicamente, no visible en frontend
 */
const ENTITY_STATUS = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  DELETED: 'deleted'
};

/**
 * Obtener todas las marcas con paginación y filtros
 * Por defecto excluye los registros con status='deleted'
 */
const getAll = async ({ page = 1, limit = 10, status, name, product_type, includeDeleted = false }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      id,
      name,
      description,
      product_type,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM brands
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  // Excluir deleted por defecto
  if (!includeDeleted) {
    query += ` AND status != $${paramIndex++}`;
    params.push(ENTITY_STATUS.DELETED);
  }

  if (status) {
    query += ` AND status = $${paramIndex++}`;
    params.push(status);
  }

  if (name) {
    query += ` AND name ILIKE $${paramIndex++}`;
    params.push(`%${name}%`);
  }

  if (product_type) {
    query += ` AND product_type = $${paramIndex++}`;
    params.push(product_type);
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
 * Obtener marca por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      id,
      name,
      description,
      product_type,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM brands
    WHERE id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener marca por nombre
 */
const getByName = async (name) => {
  const query = `SELECT * FROM brands WHERE name = $1`;
  const result = await pool.query(query, [name]);
  return result.rows[0] || null;
};

/**
 * Crear marca
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO brands (
      name, description, product_type, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5)
    RETURNING id, name, description, product_type, status, (status = 'active') AS is_active, date_time_registration
  `;
  const values = [
    data.name,
    data.description || null,
    data.product_type || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar marca
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.description !== undefined) {
    fields.push(`description = $${paramIndex++}`);
    values.push(data.description);
  }
  if (data.product_type !== undefined) {
    fields.push(`product_type = $${paramIndex++}`);
    values.push(data.product_type);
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
    UPDATE brands
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, name, description, product_type, status, (status = 'active') AS is_active
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar marca (soft delete - cambia a 'deleted')
 * El registro ya no será visible en el frontend
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE brands
    SET status = $3,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND status != $3
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId, ENTITY_STATUS.DELETED]);
  return result.rows[0] || null;
};

/**
 * Desactivar marca (cambia a 'inactive')
 * El registro sigue visible pero no utilizable
 */
const deactivate = async (id, userId) => {
  const query = `
    UPDATE brands
    SET status = $3,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND status = $4
    RETURNING id, name, description, product_type, status, (status = 'active') AS is_active
  `;
  const result = await pool.query(query, [id, userId, ENTITY_STATUS.INACTIVE, ENTITY_STATUS.ACTIVE]);
  return result.rows[0] || null;
};

/**
 * Activar marca (cambia a 'active')
 * Reactiva un registro inactivo
 */
const activate = async (id, userId) => {
  const query = `
    UPDATE brands
    SET status = $3,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND status = $4
    RETURNING id, name, description, product_type, status, (status = 'active') AS is_active
  `;
  const result = await pool.query(query, [id, userId, ENTITY_STATUS.ACTIVE, ENTITY_STATUS.INACTIVE]);
  return result.rows[0] || null;
};

/**
 * Alternar estado entre active/inactive
 */
const toggleStatus = async (id, userId) => {
  // Primero obtener el estado actual
  const current = await getById(id);
  if (!current || current.status === ENTITY_STATUS.DELETED) {
    return null;
  }

  const newStatus = current.status === ENTITY_STATUS.ACTIVE
    ? ENTITY_STATUS.INACTIVE
    : ENTITY_STATUS.ACTIVE;

  const query = `
    UPDATE brands
    SET status = $3,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id, name, description, product_type, status, (status = 'active') AS is_active
  `;
  const result = await pool.query(query, [id, userId, newStatus]);
  return result.rows[0] || null;
};

/**
 * Contar productos asociados a una marca
 */
const countProducts = async (brandId) => {
  const query = `
    SELECT COUNT(*) as count
    FROM products
    WHERE brand_id = $1 AND status <> 'deleted'
  `;
  const result = await pool.query(query, [brandId]);
  return parseInt(result.rows[0].count) || 0;
};

module.exports = {
  ENTITY_STATUS,
  getAll,
  getById,
  getByName,
  create,
  update,
  remove,
  deactivate,
  activate,
  toggleStatus,
  countProducts
};
