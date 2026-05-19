const pool = require('../config/db');

/**
 * Obtener todas las unidades de medida con filtros
 */
const getAll = async ({ page = 1, limit = 10, is_active, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      id,
      code,
      name,
      abbreviation,
      description,
      allows_decimals,
      is_active,
      created_at,
      updated_at
    FROM measurement_units
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (is_active !== undefined) {
    query += ` AND is_active = $${paramIndex++}`;
    params.push(is_active);
  }

  if (search) {
    query += ` AND (name ILIKE $${paramIndex} OR code ILIKE $${paramIndex} OR abbreviation ILIKE $${paramIndex})`;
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
 * Listar unidades activas (para selects)
 */
const list = async () => {
  const query = `
    SELECT id, code, name, abbreviation, description, allows_decimals
    FROM measurement_units
    WHERE is_active = true
    ORDER BY name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener unidad por ID
 */
const getById = async (id) => {
  const query = `
    SELECT id, code, name, abbreviation, description, allows_decimals, is_active, created_at, updated_at
    FROM measurement_units
    WHERE id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener unidad por código
 */
const getByCode = async (code) => {
  const query = `SELECT * FROM measurement_units WHERE code = $1`;
  const result = await pool.query(query, [code]);
  return result.rows[0] || null;
};

/**
 * Crear unidad de medida
 */
const create = async (data) => {
  const query = `
    INSERT INTO measurement_units (code, name, abbreviation, description, is_active, allows_decimals)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, code, name, abbreviation, description, allows_decimals, is_active, created_at
  `;
  const values = [
    data.code.toUpperCase(),
    data.name,
    data.abbreviation,
    data.description || null,
    data.is_active !== undefined ? data.is_active : true,
    data.allows_decimals !== undefined ? data.allows_decimals : false
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar unidad de medida
 */
const update = async (id, data) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.code !== undefined) {
    fields.push(`code = $${paramIndex++}`);
    values.push(data.code.toUpperCase());
  }
  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.abbreviation !== undefined) {
    fields.push(`abbreviation = $${paramIndex++}`);
    values.push(data.abbreviation);
  }
  if (data.description !== undefined) {
    fields.push(`description = $${paramIndex++}`);
    values.push(data.description);
  }
  if (data.is_active !== undefined) {
    fields.push(`is_active = $${paramIndex++}`);
    values.push(data.is_active);
  }
  if (data.allows_decimals !== undefined) {
    fields.push(`allows_decimals = $${paramIndex++}`);
    values.push(data.allows_decimals);
  }

  fields.push(`updated_at = NOW()`);
  values.push(id);

  const query = `
    UPDATE measurement_units
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, code, name, abbreviation, description, allows_decimals, is_active, updated_at
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar unidad de medida (hard delete)
 * Solo si no tiene productos asociados
 */
const remove = async (id) => {
  const query = `DELETE FROM measurement_units WHERE id = $1 RETURNING id`;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Alternar estado activo/inactivo
 */
const toggleActive = async (id) => {
  const query = `
    UPDATE measurement_units
    SET is_active = NOT is_active,
        updated_at = NOW()
    WHERE id = $1
    RETURNING id, code, name, abbreviation, description, allows_decimals, is_active
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Contar productos que usan esta unidad
 */
const countProducts = async (unitId) => {
  const query = `
    SELECT COUNT(*) as count
    FROM products
    WHERE unit_id = $1 AND status <> 'deleted'
  `;
  const result = await pool.query(query, [unitId]);
  return parseInt(result.rows[0].count) || 0;
};

module.exports = {
  getAll,
  list,
  getById,
  getByCode,
  create,
  update,
  remove,
  toggleActive,
  countProducts
};
