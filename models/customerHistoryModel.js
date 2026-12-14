const pool = require('../config/db');
const {
  PAYMENT_BEHAVIOR_LABELS,
  CUSTOMER_TYPE_LABELS,
  LOYALTY_LABELS,
  STATUS_LABELS
} = require('../utils/customerConstants');

// ============================================================
// HISTORIAL DE MODIFICACIONES DEL CLIENTE (customer_audit_log)
//
// Cada alta, edición, cambio de estado o de calificación queda registrada
// con: qué cambió (valor anterior → nuevo), quién lo hizo, su rol, desde
// dónde (módulo) y la fecha/hora. Los valores se guardan ya formateados
// para que el historial se lea igual aunque cambien los catálogos.
// ============================================================

const ACTIONS = {
  CREACION: 'CREACION',
  EDICION: 'EDICION',
  ACTIVACION: 'ACTIVACION',
  INACTIVACION: 'INACTIVACION',
  ELIMINACION: 'ELIMINACION',
  COMPORTAMIENTO_PAGO: 'COMPORTAMIENTO_PAGO',
  PRECIO_ESPECIAL: 'PRECIO_ESPECIAL',
  BALONES_COCINA: 'BALONES_COCINA',
  ACCESO_APP: 'ACCESO_APP'
};

// Módulo desde el que se hizo el cambio
const SOURCES = {
  CLIENTES: 'CLIENTES',
  CREDITOS: 'CREDITOS',
  COBRO: 'COBRO',
  PORTAL: 'PORTAL',
  SISTEMA: 'SISTEMA'
};

const money = (v) => `S/ ${(parseFloat(v) || 0).toFixed(2)}`;

const formatDate = (v) => {
  if (!v) return null;
  if (v instanceof Date) {
    return `${String(v.getUTCDate()).padStart(2, '0')}/${String(v.getUTCMonth() + 1).padStart(2, '0')}/${v.getUTCFullYear()}`;
  }
  const [y, m, d] = String(v).split('T')[0].split('-');
  return d && m && y ? `${d}/${m}/${y}` : String(v);
};

/**
 * Campos auditados: etiqueta legible, normalización para comparar y formato para mostrar.
 */
const FIELD_DEFS = {
  full_name: { label: 'Nombre completo' },
  email: { label: 'Email', normalize: (v) => (v ? String(v).trim().toLowerCase() : null) },
  phone: { label: 'Teléfono' },
  birth_date: {
    label: 'Fecha de nacimiento',
    normalize: (v) => (v ? (v instanceof Date ? v.toISOString() : String(v)).split('T')[0] : null),
    format: formatDate
  },
  dni: { label: 'DNI / RUC' },
  customer_type: { label: 'Tipo de cliente', format: (v) => CUSTOMER_TYPE_LABELS[v] || v },
  address: { label: 'Dirección' },
  district: { label: 'Distrito' },
  reference: { label: 'Referencia' },
  location: { label: 'Ubicación GPS' },
  loyalty_level: { label: 'Nivel', format: (v) => LOYALTY_LABELS[v] || v },
  credit_limit: {
    label: 'Límite de crédito',
    normalize: (v) => (parseFloat(v) || 0).toFixed(2),
    format: money
  },
  credit_days: {
    label: 'Días de crédito autorizados',
    normalize: (v) => String(parseInt(v, 10) || 0),
    format: (v) => `${parseInt(v, 10) || 0} días`
  },
  payment_condition: {
    label: 'Condición de pago',
    format: (v) => (v === 'CREDITO' ? 'Crédito' : 'Contado')
  },
  payment_behavior: {
    label: 'Comportamiento de pago',
    format: (v) => PAYMENT_BEHAVIOR_LABELS[v] || v
  },
  status: { label: 'Estado', format: (v) => STATUS_LABELS[v] || v }
};

const normalizeValue = (field, value) => {
  const def = FIELD_DEFS[field] || {};
  if (def.normalize) return def.normalize(value);
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

const formatValue = (field, value) => {
  if (value === null || value === undefined || value === '') return null;
  const def = FIELD_DEFS[field] || {};
  return def.format ? def.format(value) : String(value);
};

/**
 * Compara el estado anterior y el nuevo de los campos auditados.
 * @returns {Array<{field,label,from,to}>} solo los campos que cambiaron
 */
const diff = (before, after) => {
  const changes = [];
  Object.keys(FIELD_DEFS).forEach((field) => {
    if (!(field in after)) return;
    const prev = normalizeValue(field, before[field]);
    const next = normalizeValue(field, after[field]);
    if (prev !== next) {
      changes.push({
        field,
        label: FIELD_DEFS[field].label,
        from: formatValue(field, prev),
        to: formatValue(field, next)
      });
    }
  });
  return changes;
};

/**
 * Describe una ubicación GPS para el historial.
 */
const describeLocation = (lat, lng) =>
  lat !== null && lat !== undefined && lat !== '' && lng !== null && lng !== undefined && lng !== ''
    ? `${parseFloat(lat).toFixed(6)}, ${parseFloat(lng).toFixed(6)}`
    : null;

/**
 * Registra una entrada en el historial. Usar dentro de la misma transacción
 * que el cambio (db = client de la transacción).
 * @param {Object} db - pool o client
 * @param {Object} entry
 * @param {number} entry.customerId
 * @param {string} entry.action - ACTIONS.*
 * @param {Array}  entry.changes - [{field,label,from,to}]
 * @param {Object} entry.actor - { id, role_code } (null = sistema)
 * @param {string} entry.source - SOURCES.*
 * @param {string} entry.notes
 */
const log = async (db, { customerId, action, changes = [], actor = null, source = SOURCES.CLIENTES, notes = null }) => {
  await db.query(
    `INSERT INTO customer_audit_log (customer_id, action, changes, source, notes, user_id, user_role)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
    [
      customerId,
      action,
      JSON.stringify(changes),
      source,
      notes ? String(notes).slice(0, 255) : null,
      actor?.id || null,
      actor?.role_code || null
    ]
  );
};

/**
 * Historial de un cliente, del más reciente al más antiguo.
 */
const getByCustomer = async (customerId, { page = 1, limit = 50 } = {}) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * safeLimit;

  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT
         l.id, l.action, l.changes, l.source, l.notes, l.user_role, l.created_at,
         l.user_id, u.full_name AS user_name
       FROM customer_audit_log l
       LEFT JOIN users u ON u.id = l.user_id
       WHERE l.customer_id = $1
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT $2 OFFSET $3`,
      [customerId, safeLimit, offset]
    ),
    pool.query('SELECT COUNT(*)::int AS total FROM customer_audit_log WHERE customer_id = $1', [customerId])
  ]);

  return {
    data: rows.rows,
    pagination: {
      page: Math.max(parseInt(page, 10) || 1, 1),
      limit: safeLimit,
      total: count.rows[0].total,
      totalPages: Math.ceil(count.rows[0].total / safeLimit)
    }
  };
};

/**
 * Última modificación registrada (para "Última actualización / Actualizado por").
 */
const getLastEntry = async (customerId) => {
  const result = await pool.query(
    `SELECT l.action, l.created_at, l.user_role, u.full_name AS user_name
     FROM customer_audit_log l
     LEFT JOIN users u ON u.id = l.user_id
     WHERE l.customer_id = $1
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 1`,
    [customerId]
  );
  return result.rows[0] || null;
};

module.exports = {
  ACTIONS,
  SOURCES,
  FIELD_DEFS,
  diff,
  describeLocation,
  formatValue,
  log,
  getByCustomer,
  getLastEntry
};
