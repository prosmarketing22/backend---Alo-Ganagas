const pool = require('../config/db');

/**
 * MODELO DE CATEGORÍAS DE GASTOS
 * Configuración de categorías para gastos de caja
 */

/**
 * Obtener todas las categorías activas
 */
const getAll = async (includeInactive = false) => {
  let whereClause = `WHERE status = 'active'`;
  if (!includeInactive) {
    whereClause += ` AND is_active = true`;
  }

  const query = `
    SELECT
      id, name, description, is_active, display_order,
      date_time_registration
    FROM expense_categories
    ${whereClause}
    ORDER BY display_order ASC, name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener categoría por ID
 */
const getById = async (id) => {
  const query = `
    SELECT * FROM expense_categories
    WHERE id = $1 AND status = 'active'
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Crear nueva categoría
 */
const create = async (data, userId) => {
  const { name, description, display_order = 0 } = data;

  // Verificar que no exista una categoría con el mismo nombre
  const existsQuery = `
    SELECT id FROM expense_categories
    WHERE LOWER(name) = LOWER($1) AND status = 'active'
  `;
  const existsResult = await pool.query(existsQuery, [name]);
  if (existsResult.rows.length > 0) {
    throw new Error('Ya existe una categoría con ese nombre');
  }

  const query = `
    INSERT INTO expense_categories (
      name, description, display_order, is_active,
      status, user_id_registration
    ) VALUES ($1, $2, $3, true, 'active', $4)
    RETURNING *
  `;
  const result = await pool.query(query, [name, description, display_order, userId]);
  return result.rows[0];
};

/**
 * Actualizar categoría
 */
const update = async (id, data, userId) => {
  const { name, description, display_order, is_active } = data;

  // Verificar que existe
  const exists = await getById(id);
  if (!exists) {
    throw new Error('Categoría no encontrada');
  }

  // Si cambia el nombre, verificar que no exista otra con ese nombre
  if (name && name.toLowerCase() !== exists.name.toLowerCase()) {
    const existsQuery = `
      SELECT id FROM expense_categories
      WHERE LOWER(name) = LOWER($1) AND id != $2 AND status = 'active'
    `;
    const existsResult = await pool.query(existsQuery, [name, id]);
    if (existsResult.rows.length > 0) {
      throw new Error('Ya existe otra categoría con ese nombre');
    }
  }

  const query = `
    UPDATE expense_categories
    SET name = COALESCE($2, name),
        description = COALESCE($3, description),
        display_order = COALESCE($4, display_order),
        is_active = COALESCE($5, is_active),
        user_id_modification = $6,
        date_time_modification = NOW()
    WHERE id = $1 AND status = 'active'
    RETURNING *
  `;
  const result = await pool.query(query, [
    id, name, description, display_order, is_active, userId
  ]);
  return result.rows[0];
};

/**
 * Eliminar categoría (soft delete)
 */
const remove = async (id, userId) => {
  // Verificar que existe
  const exists = await getById(id);
  if (!exists) {
    throw new Error('Categoría no encontrada');
  }

  // Verificar que no tenga gastos asociados
  const expensesQuery = `
    SELECT COUNT(*) as count FROM cash_register_expenses
    WHERE category_id = $1 AND status = 'active'
  `;
  const expensesResult = await pool.query(expensesQuery, [id]);
  if (parseInt(expensesResult.rows[0].count) > 0) {
    throw new Error('No se puede eliminar una categoría con gastos asociados. Desactívela en su lugar.');
  }

  const query = `
    UPDATE expense_categories
    SET status = 'deleted',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

/**
 * Reordenar categorías
 */
const reorder = async (orderedIds, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    for (let i = 0; i < orderedIds.length; i++) {
      await client.query(`
        UPDATE expense_categories
        SET display_order = $2,
            user_id_modification = $3,
            date_time_modification = NOW()
        WHERE id = $1 AND status = 'active'
      `, [orderedIds[i], i + 1, userId]);
    }

    await client.query('COMMIT');

    return await getAll();
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  getAll,
  getById,
  create,
  update,
  remove,
  reorder
};
