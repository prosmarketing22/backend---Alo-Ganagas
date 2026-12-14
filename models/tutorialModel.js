const pool = require('../config/db');

// ============================================================
// VIDEOTUTORIALES Y BENEFICIOS - acceso a datos
// Secciones (tutorial_sections) y sus contenidos (tutorials).
// Las reglas de archivos y enlaces están en utils/tutorialMedia.js;
// la validación del formulario, en el controlador.
// ============================================================

class TutorialError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const SECTION_COLUMNS = `
  s.id, s.name, s.description, s.sort_order, s.is_active,
  s.date_time_registration, s.date_time_modification
`;

const ITEM_COLUMNS = `
  t.id, t.section_id, t.title, t.description, t.content_type,
  t.file_path, t.file_name, t.file_mime, t.file_size, t.external_url,
  t.cover_path, t.duration_seconds, t.sort_order, t.is_active,
  t.view_count, t.published_at, t.date_time_registration, t.date_time_modification
`;

const toInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
};

const normalizeItem = (row) => ({
  ...row,
  file_size: row.file_size === null ? null : Number(row.file_size)
});

// Agrupa los contenidos dentro de su sección, respetando el orden de ambos
const groupSections = (sections, items) => {
  const bySection = new Map(sections.map((s) => [s.id, { ...s, items: [] }]));
  items.forEach((item) => {
    bySection.get(item.section_id)?.items.push(normalizeItem(item));
  });
  return [...bySection.values()];
};

// ============================================================
// Lectura
// ============================================================

/**
 * Lo que ve el cliente: solo secciones activas con al menos un contenido activo.
 * No expone el contador de vistas ni datos de auditoría.
 */
const getPublicCatalog = async () => {
  const [sections, items] = await Promise.all([
    pool.query(`
      SELECT s.id, s.name, s.description, s.sort_order
      FROM tutorial_sections s
      WHERE s.is_active = true
      ORDER BY s.sort_order, s.id
    `),
    pool.query(`
      SELECT t.id, t.section_id, t.title, t.description, t.content_type,
             t.file_path, t.file_name, t.file_mime, t.file_size, t.external_url,
             t.cover_path, t.duration_seconds, t.sort_order, t.published_at
      FROM tutorials t
      JOIN tutorial_sections s ON s.id = t.section_id AND s.is_active = true
      WHERE t.is_active = true
      ORDER BY t.sort_order, t.id
    `)
  ]);
  return groupSections(sections.rows, items.rows).filter((s) => s.items.length > 0);
};

/** Gerencia: todas las secciones y todos los contenidos, activos o no */
const getAdminCatalog = async () => {
  const [sections, items] = await Promise.all([
    pool.query(`SELECT ${SECTION_COLUMNS} FROM tutorial_sections s ORDER BY s.sort_order, s.id`),
    pool.query(`SELECT ${ITEM_COLUMNS} FROM tutorials t ORDER BY t.sort_order, t.id`)
  ]);
  return groupSections(sections.rows, items.rows);
};

const getSectionById = async (id, db = pool) => {
  const { rows } = await db.query(`SELECT ${SECTION_COLUMNS} FROM tutorial_sections s WHERE s.id = $1`, [id]);
  return rows[0] || null;
};

const getItemById = async (id, db = pool) => {
  const { rows } = await db.query(`SELECT ${ITEM_COLUMNS} FROM tutorials t WHERE t.id = $1`, [id]);
  return rows[0] ? normalizeItem(rows[0]) : null;
};

// ============================================================
// Secciones
// ============================================================

const createSection = async ({ name, description, is_active }, userId) => {
  const { rows } = await pool.query(
    `INSERT INTO tutorial_sections (name, description, is_active, sort_order, user_id_registration)
     VALUES ($1, $2, $3, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tutorial_sections), $4)
     RETURNING id`,
    [name, description, is_active, userId]
  );
  return getSectionById(rows[0].id);
};

const updateSection = async (id, { name, description, is_active }, userId) => {
  const { rowCount } = await pool.query(
    `UPDATE tutorial_sections
     SET name = $2, description = $3, is_active = $4,
         user_id_modification = $5, date_time_modification = NOW()
     WHERE id = $1`,
    [id, name, description, is_active, userId]
  );
  if (rowCount === 0) throw new TutorialError('Sección no encontrada', 404);
  return getSectionById(id);
};

const setSectionActive = async (id, isActive, userId) => {
  const { rowCount } = await pool.query(
    `UPDATE tutorial_sections
     SET is_active = $2, user_id_modification = $3, date_time_modification = NOW()
     WHERE id = $1`,
    [id, isActive, userId]
  );
  if (rowCount === 0) throw new TutorialError('Sección no encontrada', 404);
  return getSectionById(id);
};

/** Guarda el orden de TODAS las secciones (la lista debe traerlas todas, sin repetir) */
const reorderSections = async (ids, userId) => {
  const order = (Array.isArray(ids) ? ids : []).map(toInt);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT id FROM tutorial_sections FOR UPDATE');
    const current = new Set(rows.map((r) => r.id));
    if (order.length !== current.size || new Set(order).size !== order.length || order.some((id) => !current.has(id))) {
      throw new TutorialError('El orden enviado no coincide con las secciones actuales. Recarga la página.', 409);
    }
    for (let i = 0; i < order.length; i += 1) {
      await client.query(
        `UPDATE tutorial_sections
         SET sort_order = $2, user_id_modification = $3, date_time_modification = NOW()
         WHERE id = $1 AND sort_order IS DISTINCT FROM $2`,
        [order[i], i + 1, userId]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Elimina la sección y sus contenidos (ON DELETE CASCADE).
 * @returns {Promise<string[]>} archivos que quedaron sin uso, para borrarlos del almacenamiento
 */
const deleteSection = async (id) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      'SELECT file_path, cover_path FROM tutorials WHERE section_id = $1',
      [id]
    );
    const { rowCount } = await client.query('DELETE FROM tutorial_sections WHERE id = $1', [id]);
    if (rowCount === 0) throw new TutorialError('Sección no encontrada', 404);
    await client.query('COMMIT');
    return rows.flatMap((r) => [r.file_path, r.cover_path]).filter(Boolean);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ============================================================
// Contenidos
// ============================================================

const ITEM_FIELDS = [
  'section_id', 'title', 'description', 'content_type', 'file_path', 'file_name',
  'file_mime', 'file_size', 'external_url', 'cover_path', 'duration_seconds', 'is_active'
];

const createItem = async (data, userId) => {
  const values = ITEM_FIELDS.map((field) => data[field] ?? null);
  const { rows } = await pool.query(
    `INSERT INTO tutorials (${ITEM_FIELDS.join(', ')}, sort_order, user_id_registration)
     VALUES (${ITEM_FIELDS.map((_, i) => `$${i + 1}`).join(', ')},
             (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tutorials WHERE section_id = $1),
             $${ITEM_FIELDS.length + 1})
     RETURNING id`,
    [...values, userId]
  );
  return getItemById(rows[0].id);
};

/**
 * Reemplaza los datos del contenido. Si cambia de sección pasa al final de la nueva.
 * Al volver a activarse un contenido inactivo se considera recién publicado
 * (insignia "Nuevo" en la App).
 */
const updateItem = async (id, data, userId) => {
  const sets = ITEM_FIELDS.map((field, i) => `${field} = $${i + 2}`);
  const values = ITEM_FIELDS.map((field) => data[field] ?? null);
  const { rowCount } = await pool.query(
    `UPDATE tutorials SET
       ${sets.join(',\n       ')},
       sort_order = CASE WHEN section_id = $2 THEN sort_order
                         ELSE (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM tutorials WHERE section_id = $2) END,
       published_at = CASE WHEN is_active = false AND $${ITEM_FIELDS.indexOf('is_active') + 2} = true
                           THEN NOW() ELSE published_at END,
       user_id_modification = $${ITEM_FIELDS.length + 2},
       date_time_modification = NOW()
     WHERE id = $1`,
    [id, ...values, userId]
  );
  if (rowCount === 0) throw new TutorialError('Contenido no encontrado', 404);
  return getItemById(id);
};

const setItemActive = async (id, isActive, userId) => {
  const { rowCount } = await pool.query(
    `UPDATE tutorials
     SET published_at = CASE WHEN is_active = false AND $2 = true THEN NOW() ELSE published_at END,
         is_active = $2, user_id_modification = $3, date_time_modification = NOW()
     WHERE id = $1`,
    [id, isActive, userId]
  );
  if (rowCount === 0) throw new TutorialError('Contenido no encontrado', 404);
  return getItemById(id);
};

/** Guarda el orden de TODOS los contenidos de una sección */
const reorderItems = async (sectionId, ids, userId) => {
  const order = (Array.isArray(ids) ? ids : []).map(toInt);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT id FROM tutorials WHERE section_id = $1 FOR UPDATE', [sectionId]);
    const current = new Set(rows.map((r) => r.id));
    if (order.length !== current.size || new Set(order).size !== order.length || order.some((id) => !current.has(id))) {
      throw new TutorialError('El orden enviado no coincide con los contenidos de la sección. Recarga la página.', 409);
    }
    for (let i = 0; i < order.length; i += 1) {
      await client.query(
        `UPDATE tutorials
         SET sort_order = $2, user_id_modification = $3, date_time_modification = NOW()
         WHERE id = $1 AND sort_order IS DISTINCT FROM $2`,
        [order[i], i + 1, userId]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** @returns {Promise<string[]>} archivos del contenido eliminado */
const deleteItem = async (id) => {
  const { rows } = await pool.query(
    'DELETE FROM tutorials WHERE id = $1 RETURNING file_path, cover_path',
    [id]
  );
  if (rows.length === 0) throw new TutorialError('Contenido no encontrado', 404);
  return [rows[0].file_path, rows[0].cover_path].filter(Boolean);
};

/** Cuenta una apertura del contenido por un cliente (solo si sigue publicado) */
const registerView = async (id) => {
  await pool.query(
    `UPDATE tutorials t SET view_count = view_count + 1
     FROM tutorial_sections s
     WHERE t.id = $1 AND s.id = t.section_id AND t.is_active = true AND s.is_active = true`,
    [id]
  );
};

module.exports = {
  TutorialError,
  getPublicCatalog,
  getAdminCatalog,
  getSectionById,
  getItemById,
  createSection,
  updateSection,
  setSectionActive,
  reorderSections,
  deleteSection,
  createItem,
  updateItem,
  setItemActive,
  reorderItems,
  deleteItem,
  registerView
};
