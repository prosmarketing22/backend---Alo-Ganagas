const pool = require('../config/db');

// ============================================================
// SERVICIOS A DOMICILIO - utilidades compartidas
//
// Las usan el modelo principal (homeServiceModel), la disponibilidad de los
// repartidores (homeServiceAvailability) y los costos del servicio
// (homeServiceCostModel). No depende de ninguno de ellos (sin ciclos).
// ============================================================

class HomeServiceError extends Error {
  constructor(message, status = 400, code = undefined, details = undefined) {
    super(message);
    this.name = 'HomeServiceError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Tipos de servicio. El código de cada solicitud lleva el prefijo del tipo (LC-00001, MR-00002). */
const SERVICE_KINDS = {
  MANTENIMIENTO_REPARACION: {
    label: 'Mantenimiento y Reparación',
    noun: 'mantenimiento y reparación de cocina',
    prefix: 'MR'
  },
  LAVADO_COCINA: {
    label: 'Lavado de Cocina',
    noun: 'lavado de cocina',
    prefix: 'LC'
  }
};
const KIND_CODES = Object.keys(SERVICE_KINDS);
const kindLabel = (kind) => SERVICE_KINDS[kind]?.label || 'Servicio';
const kindNoun = (kind) => SERVICE_KINDS[kind]?.noun || 'servicio';

const STATUS_LABELS = {
  PENDIENTE: 'Pendiente',
  EN_EVALUACION: 'En evaluación',
  CONFIRMADO: 'Confirmado',
  ASIGNADO: 'Asignado',
  EN_CAMINO: 'En camino',
  EN_DOMICILIO: 'En el domicilio',
  EN_PROCESO: 'En proceso',
  FINALIZADO: 'Finalizado',
  CANCELADO: 'Cancelado'
};
const STATUSES = Object.keys(STATUS_LABELS);
const FINAL_STATUSES = ['FINALIZADO', 'CANCELADO'];
// Estados en que el servicio ocupa la agenda del repartidor
const WORKER_BUSY_STATUSES = ['ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO', 'EN_PROCESO'];
// Estados en que el repartidor ya está atendiendo (fuera de la oficina)
const WORKER_ON_SITE_STATUSES = ['EN_CAMINO', 'EN_DOMICILIO', 'EN_PROCESO'];

const MAX_MONEY = 99999.99;

// ------------------------------------------------------------
// Texto, montos y fechas
// ------------------------------------------------------------

const cleanText = (value, max) => {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
};

const cleanMultiline = (value, max) => {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
};

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** Monto válido (>= min, máx. 2 decimales) o null si viene vacío. Lanza error si es inválido. */
const parseMoney = (value, label, { allowNull = true, min = 0 } = {}) => {
  if (value === undefined || value === null || value === '') {
    if (allowNull) return null;
    throw new HomeServiceError(`Ingresa ${label}`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > MAX_MONEY) {
    throw new HomeServiceError(`${label.charAt(0).toUpperCase()}${label.slice(1)} no es válido`);
  }
  return round2(n);
};

const toInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Fecha de hoy en Lima (YYYY-MM-DD) */
const limaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });

/** Minutos transcurridos del día en Lima */
const limaNowMinutes = () => {
  const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number);
  return (h % 24) * 60 + m;
};

const addDays = (dateStr, days) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
};

const isValidDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isValidTime = (value) => typeof value === 'string' && TIME_RE.test(value);

/** "09:30" → 570 */
const timeToMinutes = (value) => {
  if (!value) return null;
  const [h, m] = String(value).slice(0, 5).split(':').map(Number);
  return Number.isInteger(h) && Number.isInteger(m) ? h * 60 + m : null;
};

/** 570 → "9:30 a. m." */
const formatMinutes = (minutes) => {
  if (minutes === null || minutes === undefined) return '';
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  const suffix = h >= 12 ? 'p. m.' : 'a. m.';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
};

const formatDateEs = (dateStr) => (dateStr ? String(dateStr).slice(0, 10).split('-').reverse().join('/') : '');

const formatMoney = (n) => `S/ ${Number(n || 0).toFixed(2)}`;

/** Código interno a partir del nombre ("Cocina a leña" → "COCINA_A_LENA") */
const slugCode = (label) =>
  String(label || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36) || 'TIPO';

// La columna DATE llega como Date local del servidor: se compara como YYYY-MM-DD
const toDateString = (value) => {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

// ------------------------------------------------------------
// Base de datos
// ------------------------------------------------------------

const addEvent = (conn, requestId, { type, from = null, to = null, message = null, userId = null, role = null }) =>
  conn.query(`
    INSERT INTO home_service_events (request_id, event_type, from_status, to_status, message, user_id, user_role)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [requestId, type, from, to, message ? String(message).slice(0, 500) : null, userId, role]);

/** Bloquea la fila y devuelve el estado actual (dentro de una transacción) */
const lockRequest = async (client, id) => {
  const { rows } = await client.query('SELECT * FROM home_service_requests WHERE id = $1 FOR UPDATE', [id]);
  if (!rows[0]) throw new HomeServiceError('Solicitud no encontrada', 404);
  return rows[0];
};

const withTransaction = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Configuración (fila única que administra el GERENTE)
// ------------------------------------------------------------

const DEFAULT_DURATIONS = { MANTENIMIENTO_REPARACION: 120, LAVADO_COCINA: 180 };
const DEFAULT_APPROVAL_RULES = {
  // Repuestos del inventario: en reparaciones el repartidor pide autorización antes de usarlos
  MANTENIMIENTO_REPARACION: { inventory: true },
  // Insumos de limpieza: de uso normal, sin autorización
  LAVADO_COCINA: { inventory: false }
};
const LABOR_MODES = ['FIJO', 'POR_HORA'];

const numOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
};

const normalizeSettings = (row) => {
  if (!row) return null;
  const durations = {};
  const laborRates = {};
  const approvalRules = {};
  for (const kind of KIND_CODES) {
    const minutes = Number(row.durations?.[kind]);
    durations[kind] = Number.isInteger(minutes) && minutes >= 15 ? minutes : DEFAULT_DURATIONS[kind];
    const rate = row.labor_rates?.[kind] || {};
    laborRates[kind] = {
      mode: LABOR_MODES.includes(rate.mode) ? rate.mode : 'FIJO',
      technician_rate: numOrNull(rate.technician_rate),
      helper_rate: numOrNull(rate.helper_rate)
    };
    const rule = row.approval_rules?.[kind];
    approvalRules[kind] = {
      inventory: typeof rule?.inventory === 'boolean' ? rule.inventory : DEFAULT_APPROVAL_RULES[kind].inventory
    };
  }
  return {
    is_enabled: row.is_enabled,
    kitchen_types: Array.isArray(row.kitchen_types) ? row.kitchen_types : [],
    cleaning_types: Array.isArray(row.cleaning_types) ? row.cleaning_types : [],
    maintenance_types: Array.isArray(row.maintenance_types) ? row.maintenance_types : [],
    zones: Array.isArray(row.zones) ? row.zones : [],
    rates: row.rates && typeof row.rates === 'object' ? row.rates : {},
    time_slots: Array.isArray(row.time_slots) ? row.time_slots : [],
    min_days_ahead: Number(row.min_days_ahead),
    max_days_ahead: Number(row.max_days_ahead),
    price_note: row.price_note || '',
    durations,
    labor_rates: laborRates,
    approval_rules: approvalRules,
    travel_buffer_minutes: Number.isInteger(Number(row.travel_buffer_minutes)) ? Number(row.travel_buffer_minutes) : 30,
    items_warehouse_id: row.items_warehouse_id || null,
    items_warehouse: row.effective_warehouse_id
      ? { id: row.effective_warehouse_id, name: row.effective_warehouse_name }
      : null,
    date_time_modification: row.date_time_modification
  };
};

/** Configuración con el almacén efectivo de insumos (el elegido o el principal activo) */
const getSettings = async (conn = pool) => {
  const { rows } = await conn.query(`
    SELECT s.*,
           COALESCE(w.id, wm.id) AS effective_warehouse_id,
           COALESCE(w.name, wm.name) AS effective_warehouse_name
    FROM home_service_settings s
    LEFT JOIN warehouses w ON w.id = s.items_warehouse_id AND w.status = 'active'
    LEFT JOIN LATERAL (
      SELECT id, name FROM warehouses
      WHERE status = 'active'
      ORDER BY is_main DESC NULLS LAST, id
      LIMIT 1
    ) wm ON TRUE
    WHERE s.id = 1
  `);
  if (!rows[0]) throw new HomeServiceError('La configuración del servicio no está disponible', 503);
  return normalizeSettings(rows[0]);
};

module.exports = {
  pool,
  HomeServiceError,
  SERVICE_KINDS,
  KIND_CODES,
  kindLabel,
  kindNoun,
  STATUS_LABELS,
  STATUSES,
  FINAL_STATUSES,
  WORKER_BUSY_STATUSES,
  WORKER_ON_SITE_STATUSES,
  DEFAULT_DURATIONS,
  DEFAULT_APPROVAL_RULES,
  LABOR_MODES,
  MAX_MONEY,
  cleanText,
  cleanMultiline,
  round2,
  parseMoney,
  numOrNull,
  toInt,
  limaToday,
  limaNowMinutes,
  addDays,
  isValidDate,
  isValidTime,
  timeToMinutes,
  formatMinutes,
  formatDateEs,
  formatMoney,
  slugCode,
  toDateString,
  addEvent,
  lockRequest,
  withTransaction,
  getSettings,
  normalizeSettings
};
