const pool = require('../config/db');

/**
 * Obtener todos los documentos OSINERGMIN con paginación y búsqueda
 */
const getAll = async (page = 1, limit = 10, search = '') => {
  const offset = (page - 1) * limit;

  let whereClause = "WHERE od.status = 'active'";
  const params = [];
  let paramIndex = 1;

  if (search) {
    whereClause += ` AND (od.title ILIKE $${paramIndex} OR od.description ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM osinergmin_documents od
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      od.id,
      od.title,
      od.description,
      od.original_filename AS file_name,
      od.file_path,
      od.mime_type AS file_type,
      od.file_size,
      od.display_order,
      od.is_published,
      od.date_time_registration AS created_at,
      od.date_time_modification AS updated_at,
      u_created.full_name AS created_by_name,
      u_updated.full_name AS updated_by_name
    FROM osinergmin_documents od
    LEFT JOIN users u_created ON od.user_id_registration = u_created.id
    LEFT JOIN users u_updated ON od.user_id_modification = u_updated.id
    ${whereClause}
    ORDER BY od.display_order ASC, od.date_time_registration DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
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
 * Obtener un documento por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      od.id,
      od.title,
      od.description,
      od.original_filename AS file_name,
      od.file_path,
      od.mime_type AS file_type,
      od.file_size,
      od.display_order,
      od.is_published,
      od.date_time_registration AS created_at,
      od.date_time_modification AS updated_at,
      u_created.full_name AS created_by_name,
      u_updated.full_name AS updated_by_name
    FROM osinergmin_documents od
    LEFT JOIN users u_created ON od.user_id_registration = u_created.id
    LEFT JOIN users u_updated ON od.user_id_modification = u_updated.id
    WHERE od.id = $1 AND od.status = 'active'
  `;

  const result = await pool.query(query, [id]);
  return result.rows[0];
};

/**
 * Crear un nuevo documento
 */
const create = async (data) => {
  const {
    title,
    description,
    file_name,
    file_path,
    file_type,
    file_size,
    display_order = 0,
    is_published = false,
    created_by
  } = data;

  const query = `
    INSERT INTO osinergmin_documents (
      title,
      description,
      original_filename,
      file_path,
      mime_type,
      file_size,
      display_order,
      is_published,
      user_id_registration,
      status
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')
    RETURNING *
  `;

  const result = await pool.query(query, [
    title,
    description,
    file_name,
    file_path,
    file_type,
    file_size,
    display_order,
    is_published,
    created_by
  ]);

  return result.rows[0];
};

/**
 * Actualizar datos del documento (sin archivo)
 */
const update = async (id, data, userId) => {
  const { title, description, display_order } = data;

  const fields = [];
  const params = [];
  let paramIndex = 1;

  if (title !== undefined) {
    fields.push(`title = $${paramIndex++}`);
    params.push(title);
  }

  if (description !== undefined) {
    fields.push(`description = $${paramIndex++}`);
    params.push(description);
  }

  if (display_order !== undefined) {
    fields.push(`display_order = $${paramIndex++}`);
    params.push(display_order);
  }

  if (fields.length === 0) {
    return null;
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  params.push(userId);

  fields.push(`date_time_modification = NOW()`);

  params.push(id);

  const query = `
    UPDATE osinergmin_documents
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex} AND status = 'active'
    RETURNING *
  `;

  const result = await pool.query(query, params);
  return result.rows[0];
};

/**
 * Actualizar archivo del documento
 */
const updateFile = async (id, fileData, userId) => {
  const { file_name, file_path, file_type, file_size } = fileData;

  const query = `
    UPDATE osinergmin_documents
    SET
      original_filename = $1,
      file_path = $2,
      mime_type = $3,
      file_size = $4,
      user_id_modification = $5,
      date_time_modification = NOW()
    WHERE id = $6 AND status = 'active'
    RETURNING *
  `;

  const result = await pool.query(query, [
    file_name,
    file_path,
    file_type,
    file_size,
    userId,
    id
  ]);

  return result.rows[0];
};

/**
 * Eliminar documento (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE osinergmin_documents
    SET
      status = 'inactive',
      user_id_modification = $1,
      date_time_modification = NOW()
    WHERE id = $2
    RETURNING *
  `;

  const result = await pool.query(query, [userId, id]);
  return result.rows[0];
};

/**
 * Publicar/Ocultar documento
 */
const togglePublish = async (id, isPublished, userId) => {
  const query = `
    UPDATE osinergmin_documents
    SET
      is_published = $1,
      user_id_modification = $2,
      date_time_modification = NOW()
    WHERE id = $3 AND status = 'active'
    RETURNING *
  `;

  const result = await pool.query(query, [isPublished, userId, id]);
  return result.rows[0];
};

/**
 * Actualizar orden de visualización
 */
const updateOrder = async (id, newOrder, userId) => {
  const query = `
    UPDATE osinergmin_documents
    SET
      display_order = $1,
      user_id_modification = $2,
      date_time_modification = NOW()
    WHERE id = $3 AND status = 'active'
    RETURNING *
  `;

  const result = await pool.query(query, [newOrder, userId, id]);
  return result.rows[0];
};

/**
 * Obtener documentos publicados (para clientes)
 */
const getPublished = async () => {
  const query = `
    SELECT
      id,
      title,
      description,
      original_filename AS file_name,
      mime_type AS file_type,
      file_size,
      display_order,
      date_time_registration AS created_at
    FROM osinergmin_documents
    WHERE status = 'active' AND is_published = true
    ORDER BY display_order ASC, date_time_registration DESC
  `;

  const result = await pool.query(query);
  return result.rows;
};

module.exports = {
  getAll,
  getById,
  create,
  update,
  updateFile,
  remove,
  togglePublish,
  updateOrder,
  getPublished
};
