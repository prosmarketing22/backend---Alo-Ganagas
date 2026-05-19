const pool = require('../config/db');

/**
 * Obtener todos los permisos con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, status, module: moduleFilter, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      p.id,
      p.module,
      p.name,
      p.code,
      p.description,
      p.status,
      p.date_time_registration
    FROM permissions p
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND p.status = $${paramIndex++}`;
    params.push(status);
  }

  if (moduleFilter) {
    query += ` AND p.module = $${paramIndex++}`;
    params.push(moduleFilter);
  }

  if (search) {
    query += ` AND (p.name ILIKE $${paramIndex} OR p.code ILIKE $${paramIndex} OR p.description ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  // Count total
  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Add pagination
  query += ` ORDER BY p.module ASC, p.name ASC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener todos los permisos activos (sin paginación - para selects)
 */
const getAllSimple = async () => {
  const query = `
    SELECT id, module, name, code, description
    FROM permissions
    WHERE status = 'active'
    ORDER BY module ASC, name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener permisos agrupados por módulo
 */
const getAllGroupedByModule = async () => {
  const query = `
    SELECT id, module, name, code, description
    FROM permissions
    WHERE status = 'active'
    ORDER BY module ASC, name ASC
  `;
  const result = await pool.query(query);

  // Agrupar por módulo
  const grouped = {};
  result.rows.forEach(permission => {
    if (!grouped[permission.module]) {
      grouped[permission.module] = [];
    }
    grouped[permission.module].push(permission);
  });

  return grouped;
};

/**
 * Obtener lista de módulos únicos
 */
const getModules = async () => {
  const query = `
    SELECT DISTINCT module
    FROM permissions
    WHERE status = 'active'
    ORDER BY module ASC
  `;
  const result = await pool.query(query);
  return result.rows.map(r => r.module);
};

/**
 * Obtener permiso por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      p.id,
      p.module,
      p.name,
      p.code,
      p.description,
      p.status,
      p.user_id_registration,
      p.date_time_registration,
      p.user_id_modification,
      p.date_time_modification
    FROM permissions p
    WHERE p.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener permiso por código
 */
const getByCode = async (code) => {
  const query = `SELECT * FROM permissions WHERE code = $1`;
  const result = await pool.query(query, [code]);
  return result.rows[0] || null;
};

/**
 * Crear permiso
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO permissions (module, name, code, description, status, user_id_registration)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, module, name, code, description, status, date_time_registration
  `;
  const values = [
    data.module,
    data.name,
    data.code,
    data.description || null,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar permiso
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.module !== undefined) {
    fields.push(`module = $${paramIndex++}`);
    values.push(data.module);
  }
  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.code !== undefined) {
    fields.push(`code = $${paramIndex++}`);
    values.push(data.code);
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
    UPDATE permissions
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, module, name, code, description, status
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar permiso (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE permissions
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
 * Verificar si el permiso está asignado a algún rol
 */
const isAssignedToRoles = async (id) => {
  const query = `SELECT COUNT(*) FROM roles_permissions WHERE permission_id = $1 AND status = 'active'`;
  const result = await pool.query(query, [id]);
  return parseInt(result.rows[0].count) > 0;
};

module.exports = {
  getAll,
  getAllSimple,
  getAllGroupedByModule,
  getModules,
  getById,
  getByCode,
  create,
  update,
  remove,
  isAssignedToRoles
};
