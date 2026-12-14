const crypto = require('crypto');
const pool = require('../config/db');
const s3Service = require('../services/s3Service');
const cashRegisterModel = require('./cashRegisterModel');
const { normalizeSql, searchConditions, digitsSql } = require('../utils/textSearch');

// ============================================================
// SERVICIOS A DOMICILIO - LAVADO DE COCINA
//
// Flujo de estados:
//   PENDIENTE ──► EN_EVALUACION ──► CONFIRMADO ──► ASIGNADO ──► EN_CAMINO ──► EN_PROCESO ──► FINALIZADO
//        └──────────────┴──────────────┴──────────────┴─────────────┴─────────────┴──► CANCELADO (con motivo)
//
// - El cliente solicita desde la App (con o sin precio: si no hay tarifa queda "por cotizar").
// - Base / Gerencia evalúan, cotizan, confirman, programan y asignan al trabajador.
// - El trabajador (rol REPARTIDOR, en su App) marca En camino → Servicio iniciado, sube las
//   fotos del antes y después y finaliza con materiales, observaciones y el pago recibido
//   (el pago entra a su caja abierta, como cualquier cobro).
// - Las tarifas generales solo las modifica el GERENTE.
// ============================================================

class HomeServiceError extends Error {
  constructor(message, status = 400, code = undefined) {
    super(message);
    this.name = 'HomeServiceError';
    this.status = status;
    this.code = code;
  }
}

const STATUS_LABELS = {
  PENDIENTE: 'Pendiente',
  EN_EVALUACION: 'En evaluación',
  CONFIRMADO: 'Confirmado',
  ASIGNADO: 'Asignado',
  EN_CAMINO: 'En camino',
  EN_PROCESO: 'En proceso',
  FINALIZADO: 'Finalizado',
  CANCELADO: 'Cancelado'
};

const FINAL_STATUSES = ['FINALIZADO', 'CANCELADO'];
const WORKER_ACTIVE_STATUSES = ['ASIGNADO', 'EN_CAMINO', 'EN_PROCESO'];
// Hasta dónde puede cancelar el cliente desde su App (antes de tener trabajador asignado)
const CUSTOMER_CANCELLABLE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO'];
// Hasta dónde puede cambiar el precio cada rol
const PRICE_EDITABLE_BY_BASE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO', 'ASIGNADO'];
const PRICE_EDITABLE_BY_GERENTE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'EN_PROCESO', 'FINALIZADO'];

// Métodos con los que se puede cobrar un servicio (dinero real; sin crédito, mixto ni FISE)
const PAYMENT_METHODS = ['EFECTIVO', 'YAPE', 'PLIN', 'TRANSFERENCIA'];
const PHOTO_SLOTS = { ANTES: 'before_photos', DESPUES: 'after_photos' };
const MAX_PHOTOS_PER_SLOT = 6;
const MAX_OPEN_REQUESTS_PER_CUSTOMER = 5;
const MAX_MONEY = 99999.99;

// ------------------------------------------------------------
// Utilidades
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

/** Monto válido (>= 0, máx. 2 decimales) o null si viene vacío. Lanza error si es inválido. */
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

const formatDateEs = (dateStr) => (dateStr ? dateStr.split('-').reverse().join('/') : '');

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

const getCustomerByUser = async (userId, conn = pool) => {
  const { rows } = await conn.query(`
    SELECT c.id, c.address, c.district, c.reference, c.latitude, c.longitude,
           u.full_name, u.phone, u.email
    FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE c.user_id = $1 AND c.status = 'active'
    LIMIT 1
  `, [userId]);
  return rows[0] || null;
};

const requireCustomer = async (userId, conn = pool) => {
  const customer = await getCustomerByUser(userId, conn);
  if (!customer) throw new HomeServiceError('Cliente no encontrado', 404);
  return customer;
};

const addEvent = (conn, requestId, { type, from = null, to = null, message = null, userId = null, role = null }) =>
  conn.query(`
    INSERT INTO home_service_events (request_id, event_type, from_status, to_status, message, user_id, user_role)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [requestId, type, from, to, message ? String(message).slice(0, 500) : null, userId, role]);

// ------------------------------------------------------------
// Configuración (tarifas y catálogos)
// ------------------------------------------------------------

const normalizeSettings = (row) => {
  if (!row) return null;
  return {
    is_enabled: row.is_enabled,
    kitchen_types: Array.isArray(row.kitchen_types) ? row.kitchen_types : [],
    cleaning_types: Array.isArray(row.cleaning_types) ? row.cleaning_types : [],
    rates: row.rates && typeof row.rates === 'object' ? row.rates : {},
    time_slots: Array.isArray(row.time_slots) ? row.time_slots : [],
    min_days_ahead: Number(row.min_days_ahead),
    max_days_ahead: Number(row.max_days_ahead),
    price_note: row.price_note || '',
    date_time_modification: row.date_time_modification
  };
};

const getSettings = async (conn = pool) => {
  const { rows } = await conn.query('SELECT * FROM home_service_settings WHERE id = 1');
  if (!rows[0]) throw new HomeServiceError('La configuración del servicio no está disponible', 503);
  return normalizeSettings(rows[0]);
};

/** Tarifa configurada para la combinación (número) o null = por cotizar */
const lookupRate = (settings, kitchenCode, cleaningCode) => {
  const value = settings.rates?.[kitchenCode]?.[cleaningCode];
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
};

const slotLabel = (slot) => (slot ? [slot.label, slot.range].filter(Boolean).join(' (') + (slot.range ? ')' : '') : '');

/** Valida una lista de catálogo (tipos de cocina / limpieza / horarios) conservando los códigos existentes */
const normalizeCatalogList = (input, previous, { name, max, withDescription = false, withRange = false, withDetail = false }) => {
  if (!Array.isArray(input) || input.length === 0) throw new HomeServiceError(`Agrega al menos un ${name}`);
  if (input.length > max) throw new HomeServiceError(`Máximo ${max} opciones en ${name}`);
  const previousCodes = new Set((previous || []).map((item) => item.code));
  const used = new Set();
  return input.map((item) => {
    const label = cleanText(item?.label, 80);
    if (label.length < 2) throw new HomeServiceError(`Cada ${name} necesita un nombre`);
    let code = cleanText(item?.code, 40);
    if (!code || !previousCodes.has(code)) code = slugCode(label);
    let unique = code;
    let n = 2;
    while (used.has(unique)) unique = `${code}_${n++}`;
    used.add(unique);
    const out = { code: unique, label, active: item?.active !== false };
    if (withDescription) out.description = cleanText(item?.description, 120);
    if (withRange) out.range = cleanText(item?.range, 60);
    if (withDetail) out.needs_detail = item?.needs_detail === true;
    return out;
  });
};

const updateSettings = async (payload, userId) => {
  const current = await getSettings();
  const kitchenTypes = normalizeCatalogList(payload.kitchen_types ?? current.kitchen_types, current.kitchen_types, { name: 'tipo de cocina', max: 20, withDetail: true });
  const cleaningTypes = normalizeCatalogList(payload.cleaning_types ?? current.cleaning_types, current.cleaning_types, { name: 'tipo de limpieza', max: 12, withDescription: true });
  const timeSlots = normalizeCatalogList(payload.time_slots ?? current.time_slots, current.time_slots, { name: 'horario', max: 6, withRange: true });

  const isEnabled = payload.is_enabled === undefined ? current.is_enabled : payload.is_enabled === true;
  if (isEnabled) {
    if (!kitchenTypes.some((k) => k.active)) throw new HomeServiceError('Deja activo al menos un tipo de cocina');
    if (!cleaningTypes.some((c) => c.active)) throw new HomeServiceError('Deja activo al menos un tipo de limpieza');
    if (!timeSlots.some((s) => s.active)) throw new HomeServiceError('Deja activo al menos un horario');
  }

  // Tarifas: solo combinaciones existentes; vacío = por cotizar. Se leen con el código que envió
  // el formulario (una opción nueva llega con un código temporal y aquí recibe el definitivo).
  const ratesIn = payload.rates && typeof payload.rates === 'object' ? payload.rates : current.rates;
  const kitchenInput = payload.kitchen_types ?? current.kitchen_types;
  const cleaningInput = payload.cleaning_types ?? current.cleaning_types;
  const rates = {};
  for (const [ki, kitchen] of kitchenTypes.entries()) {
    rates[kitchen.code] = {};
    const kitchenKey = cleanText(kitchenInput[ki]?.code, 40) || kitchen.code;
    for (const [ci, cleaning] of cleaningTypes.entries()) {
      const cleaningKey = cleanText(cleaningInput[ci]?.code, 40) || cleaning.code;
      const raw = ratesIn?.[kitchenKey]?.[cleaningKey];
      rates[kitchen.code][cleaning.code] = parseMoney(raw, `la tarifa de "${kitchen.label} · ${cleaning.label}"`);
    }
  }

  const minDays = payload.min_days_ahead === undefined ? current.min_days_ahead : Number(payload.min_days_ahead);
  const maxDays = payload.max_days_ahead === undefined ? current.max_days_ahead : Number(payload.max_days_ahead);
  if (!Number.isInteger(minDays) || minDays < 0 || minDays > 30) throw new HomeServiceError('La anticipación mínima debe estar entre 0 y 30 días');
  if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 180) throw new HomeServiceError('El plazo máximo debe estar entre 1 y 180 días');
  if (maxDays < minDays) throw new HomeServiceError('El plazo máximo no puede ser menor que la anticipación mínima');

  const priceNote = payload.price_note === undefined ? current.price_note : cleanText(payload.price_note, 300);

  const { rows } = await pool.query(`
    UPDATE home_service_settings
    SET is_enabled = $1, kitchen_types = $2::jsonb, cleaning_types = $3::jsonb, rates = $4::jsonb,
        time_slots = $5::jsonb, min_days_ahead = $6, max_days_ahead = $7, price_note = $8,
        user_id_modification = $9, date_time_modification = NOW()
    WHERE id = 1
    RETURNING *
  `, [isEnabled, JSON.stringify(kitchenTypes), JSON.stringify(cleaningTypes), JSON.stringify(rates),
    JSON.stringify(timeSlots), minDays, maxDays, priceNote || null, userId]);
  return normalizeSettings(rows[0]);
};

/** Lo que ve el cliente en el formulario: solo opciones activas, tarifas y fechas permitidas */
const getClientCatalog = async (userId = null) => {
  const settings = await getSettings();
  const customer = userId ? await getCustomerByUser(userId) : null;
  const today = limaToday();
  const kitchenTypes = settings.kitchen_types.filter((k) => k.active);
  const cleaningTypes = settings.cleaning_types.filter((c) => c.active);
  const rates = {};
  for (const k of kitchenTypes) {
    rates[k.code] = {};
    for (const c of cleaningTypes) rates[k.code][c.code] = lookupRate(settings, k.code, c.code);
  }
  return {
    is_enabled: settings.is_enabled,
    kitchen_types: kitchenTypes,
    cleaning_types: cleaningTypes,
    time_slots: settings.time_slots.filter((s) => s.active),
    rates,
    price_note: settings.price_note,
    min_date: addDays(today, settings.min_days_ahead),
    max_date: addDays(today, settings.max_days_ahead),
    registered_address: customer
      ? { address: customer.address || '', district: customer.district || '', reference: customer.reference || '' }
      : null,
    contact_phone: customer?.phone || ''
  };
};

// ------------------------------------------------------------
// Lecturas
// ------------------------------------------------------------

const REQUEST_SELECT = `
  SELECT
    r.*,
    to_char(r.preferred_date, 'YYYY-MM-DD') AS preferred_date,
    to_char(r.scheduled_date, 'YYYY-MM-DD') AS scheduled_date,
    to_char(r.scheduled_time, 'HH24:MI') AS scheduled_time,
    COALESCE(r.agreed_price, r.estimated_price) AS final_price,
    cu.full_name AS customer_name,
    cu.phone AS customer_phone,
    cu.email AS customer_email,
    c.dni AS customer_dni,
    c.address AS customer_address,
    c.district AS customer_district,
    w.full_name AS worker_name,
    w.phone AS worker_phone
  FROM home_service_requests r
  JOIN customers c ON c.id = r.customer_id
  JOIN users cu ON cu.id = c.user_id
  LEFT JOIN users w ON w.id = r.worker_id
`;

const paymentStatusOf = (row) => {
  const price = row.final_price === null || row.final_price === undefined ? null : Number(row.final_price);
  const paid = Number(row.amount_paid || 0);
  if (price === null) return paid > 0 ? 'PARCIAL' : 'SIN_PRECIO';
  if (paid >= price - 0.005) return price > 0 || paid > 0 ? 'PAGADO' : 'PENDIENTE';
  return paid > 0 ? 'PARCIAL' : 'PENDIENTE';
};

const decorate = (row) => {
  if (!row) return row;
  const finalPrice = row.final_price === null || row.final_price === undefined ? null : Number(row.final_price);
  const paid = Number(row.amount_paid || 0);
  return {
    ...row,
    final_price: finalPrice,
    estimated_price: row.estimated_price === null ? null : Number(row.estimated_price),
    agreed_price: row.agreed_price === null ? null : Number(row.agreed_price),
    amount_paid: paid,
    materials_cost: Number(row.materials_cost || 0),
    other_costs: Number(row.other_costs || 0),
    balance_due: finalPrice === null ? null : Math.max(0, round2(finalPrice - paid)),
    payment_status: paymentStatusOf(row),
    status_label: STATUS_LABELS[row.status] || row.status
  };
};

const getEvents = async (requestId, conn = pool) => {
  const { rows } = await conn.query(`
    SELECT e.id, e.event_type, e.from_status, e.to_status, e.message, e.user_role, e.created_at,
           u.full_name AS user_name
    FROM home_service_events e
    LEFT JOIN users u ON u.id = e.user_id
    WHERE e.request_id = $1
    ORDER BY e.created_at ASC, e.id ASC
  `, [requestId]);
  return rows;
};

const getPayments = async (requestId, conn = pool) => {
  const { rows } = await conn.query(`
    SELECT p.id, p.amount, p.payment_method, p.cash_register_id, p.operation_number, p.notes,
           p.paid_at, p.status, p.void_reason, p.voided_at,
           cr.register_number, cr.register_status,
           rb.full_name AS received_by_name,
           reg.full_name AS registered_by_name,
           vb.full_name AS voided_by_name
    FROM home_service_payments p
    LEFT JOIN cash_registers cr ON cr.id = p.cash_register_id
    LEFT JOIN users rb ON rb.id = p.received_by
    LEFT JOIN users reg ON reg.id = p.user_id_registration
    LEFT JOIN users vb ON vb.id = p.voided_by
    WHERE p.request_id = $1
    ORDER BY p.paid_at ASC, p.id ASC
  `, [requestId]);
  return rows.map((p) => ({ ...p, amount: Number(p.amount) }));
};

const getRequestRow = async (id, conn = pool) => {
  const { rows } = await conn.query(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  return rows[0] ? decorate(rows[0]) : null;
};

/** Detalle completo para Gerencia / Base */
const getRequestDetail = async (id) => {
  const request = await getRequestRow(id);
  if (!request) return null;
  const [events, payments] = await Promise.all([getEvents(id), getPayments(id)]);
  return { ...request, events, payments };
};

const buildListFilters = (filters, { skipStatus = false } = {}) => {
  const params = [];
  const where = [];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (!skipStatus && filters.status) {
    if (filters.status === 'ABIERTAS') {
      where.push(`r.status NOT IN ('FINALIZADO', 'CANCELADO')`);
    } else {
      const statuses = String(filters.status).split(',').filter((s) => STATUS_LABELS[s]);
      if (statuses.length) where.push(`r.status = ANY(${addParam(statuses)}::varchar[])`);
    }
  }
  const workerId = toInt(filters.worker_id);
  if (workerId) where.push(`r.worker_id = ${addParam(workerId)}`);
  const customerId = toInt(filters.customer_id);
  if (customerId) where.push(`r.customer_id = ${addParam(customerId)}`);
  if (filters.cleaning_type) where.push(`r.cleaning_type = ${addParam(String(filters.cleaning_type).slice(0, 40))}`);
  if (filters.payment === 'PENDIENTE') {
    where.push(`r.status = 'FINALIZADO' AND COALESCE(r.agreed_price, r.estimated_price, 0) - r.amount_paid > 0.005`);
  }
  if (isValidDate(filters.date_from)) where.push(`(r.date_time_registration AT TIME ZONE 'America/Lima')::date >= ${addParam(filters.date_from)}::date`);
  if (isValidDate(filters.date_to)) where.push(`(r.date_time_registration AT TIME ZONE 'America/Lima')::date <= ${addParam(filters.date_to)}::date`);
  if (isValidDate(filters.service_from)) where.push(`COALESCE(r.scheduled_date, r.preferred_date) >= ${addParam(filters.service_from)}::date`);
  if (isValidDate(filters.service_to)) where.push(`COALESCE(r.scheduled_date, r.preferred_date) <= ${addParam(filters.service_to)}::date`);

  if (filters.q) {
    const haystack = normalizeSql(`concat_ws(' ', r.code, cu.full_name, cu.phone, ${digitsSql('cu.phone')}, c.dni, r.address, r.district, r.contact_phone, w.full_name, r.kitchen_type_label, r.cleaning_type_label)`);
    where.push(...searchConditions(filters.q, addParam, haystack));
  }

  return { params, where, addParam };
};

const listRequests = async (filters = {}) => {
  const page = Math.max(1, toInt(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, toInt(filters.limit) || 20));
  const { params, where, addParam } = buildListFilters(filters);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const order = filters.sort === 'service'
    ? 'COALESCE(r.scheduled_date, r.preferred_date) ASC NULLS LAST, r.id ASC'
    : 'r.date_time_registration DESC, r.id DESC';

  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    ${whereSql}
    ORDER BY ${order}
    LIMIT ${addParam(limit)} OFFSET ${addParam((page - 1) * limit)}
  `, params);

  // Totales del mismo filtro (sin paginar)
  const { params: cParams, where: cWhere } = buildListFilters(filters);
  const { rows: totalRows } = await pool.query(`
    SELECT COUNT(*)::int AS total
    FROM home_service_requests r
    JOIN customers c ON c.id = r.customer_id
    JOIN users cu ON cu.id = c.user_id
    LEFT JOIN users w ON w.id = r.worker_id
    ${cWhere.length ? `WHERE ${cWhere.join(' AND ')}` : ''}
  `, cParams);

  // Contadores por estado con los demás filtros (para las pestañas)
  const { params: sParams, where: sWhere } = buildListFilters(filters, { skipStatus: true });
  const { rows: countRows } = await pool.query(`
    SELECT r.status, COUNT(*)::int AS count
    FROM home_service_requests r
    JOIN customers c ON c.id = r.customer_id
    JOIN users cu ON cu.id = c.user_id
    LEFT JOIN users w ON w.id = r.worker_id
    ${sWhere.length ? `WHERE ${sWhere.join(' AND ')}` : ''}
    GROUP BY r.status
  `, sParams);

  const counts = Object.fromEntries(Object.keys(STATUS_LABELS).map((s) => [s, 0]));
  for (const row of countRows) counts[row.status] = row.count;
  counts.ABIERTAS = Object.entries(counts).filter(([s]) => !FINAL_STATUSES.includes(s) && s !== 'ABIERTAS').reduce((sum, [, n]) => sum + n, 0);
  counts.TODAS = Object.entries(counts).filter(([s]) => STATUS_LABELS[s]).reduce((sum, [, n]) => sum + n, 0);

  const total = totalRows[0]?.total || 0;
  return {
    data: rows.map(decorate),
    counts,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
  };
};

/** Historial de servicios del cliente (ficha 360) */
const listCustomerHistory = async (customerId) => {
  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    WHERE r.customer_id = $1
    ORDER BY COALESCE(r.finished_at, r.date_time_registration) DESC, r.id DESC
    LIMIT 200
  `, [customerId]);
  const data = rows.map(decorate);
  const finished = data.filter((r) => r.status === 'FINALIZADO');
  return {
    data,
    totals: {
      total: data.length,
      finished: finished.length,
      open: data.filter((r) => !FINAL_STATUSES.includes(r.status)).length,
      billed: round2(finished.reduce((sum, r) => sum + (r.final_price || 0), 0)),
      paid: round2(data.reduce((sum, r) => sum + r.amount_paid, 0))
    }
  };
};

/** Trabajadores que pueden atender (rol REPARTIDOR activos) con su carga y caja */
const listWorkers = async () => {
  const { rows } = await pool.query(`
    SELECT u.id, u.full_name, u.phone,
      EXISTS (
        SELECT 1 FROM cash_registers cr
        WHERE cr.user_id = u.id AND cr.register_status = 'ABIERTA' AND cr.status = 'active'
      ) AS has_open_register,
      (
        SELECT COUNT(*)::int FROM home_service_requests r
        WHERE r.worker_id = u.id AND r.status IN ('ASIGNADO', 'EN_CAMINO', 'EN_PROCESO')
      ) AS active_services
    FROM users u
    JOIN roles ro ON ro.id = u.role_id
    WHERE u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR'
    ORDER BY u.full_name ASC
  `);
  return rows;
};

// ------------------------------------------------------------
// Cliente (App)
// ------------------------------------------------------------

const CUSTOMER_FIELDS = (row) => {
  if (!row) return row;
  const showWorker = ['ASIGNADO', 'EN_CAMINO', 'EN_PROCESO', 'FINALIZADO'].includes(row.status);
  return {
    id: row.id,
    code: row.code,
    service_kind: row.service_kind,
    status: row.status,
    status_label: row.status_label,
    kitchen_type: row.kitchen_type,
    kitchen_type_label: row.kitchen_type_label,
    kitchen_type_other: row.kitchen_type_other,
    cleaning_type: row.cleaning_type,
    cleaning_type_label: row.cleaning_type_label,
    address: row.address,
    district: row.district,
    reference: row.reference,
    contact_phone: row.contact_phone,
    preferred_date: row.preferred_date,
    preferred_slot: row.preferred_slot,
    preferred_slot_label: row.preferred_slot_label,
    photo_path: row.photo_path,
    notes: row.notes,
    estimated_price: row.estimated_price,
    requires_quote: row.requires_quote,
    agreed_price: row.agreed_price,
    final_price: row.final_price,
    price_accepted_by_customer: row.price_accepted_by_customer,
    amount_paid: row.amount_paid,
    balance_due: row.balance_due,
    payment_status: row.payment_status,
    scheduled_date: row.scheduled_date,
    scheduled_slot_label: row.scheduled_slot_label,
    scheduled_time: row.scheduled_time,
    worker_name: showWorker ? row.worker_name : null,
    worker_phone: showWorker && row.status !== 'FINALIZADO' ? row.worker_phone : null,
    confirmed_at: row.confirmed_at,
    assigned_at: row.assigned_at,
    on_the_way_at: row.on_the_way_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    before_photos: row.status === 'FINALIZADO' ? row.before_photos : [],
    after_photos: row.status === 'FINALIZADO' ? row.after_photos : [],
    worker_notes: row.status === 'FINALIZADO' ? row.worker_notes : null,
    created_at: row.date_time_registration,
    can_cancel: CUSTOMER_CANCELLABLE.includes(row.status),
    can_accept_price: row.status === 'EN_EVALUACION' && row.agreed_price !== null && !row.price_accepted_by_customer
  };
};

const listForCustomer = async (userId) => {
  const customer = await requireCustomer(userId);
  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    WHERE r.customer_id = $1
    ORDER BY (r.status IN ('FINALIZADO', 'CANCELADO')) ASC, r.date_time_registration DESC
    LIMIT 100
  `, [customer.id]);
  return rows.map((row) => CUSTOMER_FIELDS(decorate(row)));
};

const getForCustomer = async (userId, id) => {
  const customer = await requireCustomer(userId);
  const row = await getRequestRow(id);
  if (!row || row.customer_id !== customer.id) throw new HomeServiceError('Solicitud no encontrada', 404);
  return CUSTOMER_FIELDS(row);
};

const uploadImage = async (keyPrefix, file) => {
  const ext = file.mimetype === 'image/png' ? 'png' : (file.mimetype === 'image/webp' ? 'webp' : 'jpg');
  const key = `${keyPrefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
  await s3Service.uploadFile(key, file.buffer, file.mimetype);
  return `/uploads/${key}`;
};

/** Nueva solicitud desde la App del cliente */
const createRequest = async (userId, payload, file) => {
  const customer = await requireCustomer(userId);
  const settings = await getSettings();
  if (!settings.is_enabled) {
    throw new HomeServiceError('El servicio de lavado de cocina no está disponible por ahora. Escríbenos por WhatsApp para ayudarte.', 409, 'SERVICE_DISABLED');
  }

  const kitchen = settings.kitchen_types.find((k) => k.active && k.code === payload.kitchen_type);
  if (!kitchen) throw new HomeServiceError('Selecciona el tipo de cocina');
  const kitchenOther = cleanText(payload.kitchen_type_other, 120);
  if (kitchen.needs_detail && kitchenOther.length < 3) throw new HomeServiceError('Describe el tipo de cocina');

  const cleaning = settings.cleaning_types.find((c) => c.active && c.code === payload.cleaning_type);
  if (!cleaning) throw new HomeServiceError('Selecciona el tipo de limpieza');

  const slot = settings.time_slots.find((s) => s.active && s.code === payload.preferred_slot);
  if (!slot) throw new HomeServiceError('Selecciona el horario preferido');

  const today = limaToday();
  const minDate = addDays(today, settings.min_days_ahead);
  const maxDate = addDays(today, settings.max_days_ahead);
  if (!isValidDate(payload.preferred_date)) throw new HomeServiceError('Selecciona la fecha deseada');
  if (payload.preferred_date < minDate || payload.preferred_date > maxDate) {
    throw new HomeServiceError(`Elige una fecha entre el ${formatDateEs(minDate)} y el ${formatDateEs(maxDate)}`);
  }

  // Dirección: la registrada o una distinta para este servicio
  const useRegistered = !(payload.use_registered_address === false || payload.use_registered_address === 'false');
  let address;
  let district;
  let reference;
  let latitude = null;
  let longitude = null;
  if (useRegistered) {
    address = cleanText(customer.address, 300);
    if (!address) throw new HomeServiceError('No tienes una dirección registrada. Elige «Otra dirección» y escríbela.');
    district = cleanText(customer.district, 100) || null;
    reference = cleanText(customer.reference, 300) || null;
    latitude = customer.latitude;
    longitude = customer.longitude;
  } else {
    address = cleanText(payload.address, 300);
    if (address.length < 5) throw new HomeServiceError('Escribe la dirección donde se hará el lavado');
    district = cleanText(payload.district, 100) || null;
    reference = cleanText(payload.reference, 300) || null;
  }

  const contactPhone = cleanText(payload.contact_phone, 20).replace(/[^\d+ ]/g, '') || customer.phone || null;
  const notes = cleanMultiline(payload.notes, 1000) || null;

  const estimatedPrice = lookupRate(settings, kitchen.code, cleaning.code);

  // Doble toque o reintento: misma solicitud abierta en los últimos 10 minutos = la misma
  const { rows: duplicates } = await pool.query(`
    SELECT id FROM home_service_requests
    WHERE customer_id = $1 AND kitchen_type = $2 AND cleaning_type = $3
      AND preferred_date = $4::date AND preferred_slot = $5
      AND status NOT IN ('FINALIZADO', 'CANCELADO')
      AND date_time_registration > NOW() - INTERVAL '10 minutes'
    ORDER BY id DESC LIMIT 1
  `, [customer.id, kitchen.code, cleaning.code, payload.preferred_date, slot.code]);
  if (duplicates[0]) {
    return { request: await getForCustomer(userId, duplicates[0].id), created: false };
  }

  const { rows: openRows } = await pool.query(`
    SELECT COUNT(*)::int AS n FROM home_service_requests
    WHERE customer_id = $1 AND status NOT IN ('FINALIZADO', 'CANCELADO')
  `, [customer.id]);
  if (openRows[0].n >= MAX_OPEN_REQUESTS_PER_CUSTOMER) {
    throw new HomeServiceError('Ya tienes varias solicitudes en curso. Te contactaremos pronto; si necesitas otra, escríbenos por WhatsApp.', 409);
  }

  // La foto se sube antes de guardar (si falla la subida, no se registra la solicitud)
  const photoPath = file ? await uploadImage(`home_services/requests/customer_${customer.id}`, file) : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      INSERT INTO home_service_requests (
        code, service_kind, customer_id, status,
        kitchen_type, kitchen_type_label, kitchen_type_other,
        cleaning_type, cleaning_type_label,
        address, district, reference, latitude, longitude, uses_registered_address, contact_phone,
        preferred_date, preferred_slot, preferred_slot_label, photo_path, notes,
        estimated_price, requires_quote, user_id_registration
      ) VALUES (
        'LC-' || LPAD(nextval('home_service_code_seq')::text, 5, '0'), 'LAVADO_COCINA', $1, 'PENDIENTE',
        $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, $13,
        $14::date, $15, $16, $17, $18,
        $19, $20, $21
      )
      RETURNING id
    `, [
      customer.id,
      kitchen.code, kitchen.label, kitchen.needs_detail ? kitchenOther : (kitchenOther || null),
      cleaning.code, cleaning.label,
      address, district, reference, latitude, longitude, useRegistered, contactPhone,
      payload.preferred_date, slot.code, slotLabel(slot), photoPath, notes,
      estimatedPrice, estimatedPrice === null, userId
    ]);
    const id = rows[0].id;
    await addEvent(client, id, {
      type: 'CREADO',
      to: 'PENDIENTE',
      message: estimatedPrice === null ? 'Solicitud registrada · pendiente de cotización' : `Solicitud registrada · precio estimado ${formatMoney(estimatedPrice)}`,
      userId,
      role: 'CLIENTE'
    });
    await client.query('COMMIT');
    return { request: await getForCustomer(userId, id), created: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** El cliente acepta el precio cotizado → Confirmado */
const acceptPrice = async (userId, id) => {
  const customer = await requireCustomer(userId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`
      UPDATE home_service_requests
      SET status = 'CONFIRMADO', price_accepted_by_customer = true, price_accepted_at = NOW(),
          confirmed_at = NOW(), confirmed_by = $3, user_id_modification = $3, date_time_modification = NOW()
      WHERE id = $1 AND customer_id = $2 AND status = 'EN_EVALUACION' AND agreed_price IS NOT NULL
      RETURNING id, agreed_price
    `, [id, customer.id, userId]);
    if (!rows[0]) throw new HomeServiceError('Esta solicitud ya no está esperando tu confirmación. Actualiza la pantalla.', 409);
    await addEvent(client, id, {
      type: 'ESTADO', from: 'EN_EVALUACION', to: 'CONFIRMADO',
      message: `El cliente aceptó el precio de ${formatMoney(rows[0].agreed_price)} desde la App`,
      userId, role: 'CLIENTE'
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return getForCustomer(userId, id);
};

const cancelByCustomer = async (userId, id, reasonIn) => {
  const customer = await requireCustomer(userId);
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 3) throw new HomeServiceError('Cuéntanos el motivo de la cancelación');
  const client = await pool.connect();
  let previous;
  try {
    await client.query('BEGIN');
    const { rows: current } = await client.query(
      'SELECT status, amount_paid FROM home_service_requests WHERE id = $1 AND customer_id = $2 FOR UPDATE',
      [id, customer.id]
    );
    if (!current[0]) throw new HomeServiceError('Solicitud no encontrada', 404);
    previous = current[0].status;
    if (!CUSTOMER_CANCELLABLE.includes(previous)) {
      throw new HomeServiceError('El servicio ya fue programado con un trabajador. Para cancelarlo comunícate con nosotros.', 409);
    }
    if (Number(current[0].amount_paid) > 0) throw new HomeServiceError('Esta solicitud tiene pagos registrados. Comunícate con nosotros para cancelarla.', 409);
    await client.query(`
      UPDATE home_service_requests
      SET status = 'CANCELADO', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3,
          user_id_modification = $2, date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId, `Cancelado por el cliente: ${reason}`.slice(0, 300)]);
    await addEvent(client, id, { type: 'ESTADO', from: previous, to: 'CANCELADO', message: `Cancelado por el cliente: ${reason}`, userId, role: 'CLIENTE' });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return { request: await getForCustomer(userId, id), previousStatus: previous };
};

// ------------------------------------------------------------
// Gerencia / Base
// ------------------------------------------------------------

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

/** Pasar a evaluación (Base revisa la cocina y el precio) */
const startEvaluation = async (id, user) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (current.status !== 'PENDIENTE') throw new HomeServiceError('Solo una solicitud pendiente puede pasar a evaluación', 409);
  await client.query(`
    UPDATE home_service_requests SET status = 'EN_EVALUACION', user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ESTADO', from: 'PENDIENTE', to: 'EN_EVALUACION', message: 'En evaluación', userId: user.id, role: user.role });
  return { previousStatus: 'PENDIENTE' };
});

/**
 * Precio coordinado con el cliente para esta solicitud (no cambia las tarifas generales).
 * En una solicitud pendiente, enviar el precio la pasa a "En evaluación" (espera que el cliente acepte).
 */
const setPrice = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  const allowed = user.role === 'GERENTE' ? PRICE_EDITABLE_BY_GERENTE : PRICE_EDITABLE_BY_BASE;
  if (!allowed.includes(current.status)) {
    throw new HomeServiceError(user.role === 'GERENTE'
      ? 'No se puede cambiar el precio de una solicitud cancelada'
      : 'El servicio ya está en atención: solo Gerencia puede corregir el precio', 409);
  }
  const price = parseMoney(payload.agreed_price, 'el precio del servicio', { allowNull: false });
  if (price < Number(current.amount_paid) - 0.005) {
    throw new HomeServiceError(`El precio no puede ser menor a lo ya pagado (${formatMoney(current.amount_paid)})`, 409);
  }
  const nextStatus = current.status === 'PENDIENTE' ? 'EN_EVALUACION' : current.status;
  const previousPrice = current.agreed_price === null ? null : Number(current.agreed_price);
  await client.query(`
    UPDATE home_service_requests
    SET agreed_price = $2, status = $3::varchar,
        price_accepted_by_customer = CASE WHEN $3::varchar = 'EN_EVALUACION' THEN false ELSE price_accepted_by_customer END,
        price_accepted_at = CASE WHEN $3::varchar = 'EN_EVALUACION' THEN NULL ELSE price_accepted_at END,
        user_id_modification = $4, date_time_modification = NOW()
    WHERE id = $1
  `, [id, price, nextStatus, user.id]);
  await addEvent(client, id, {
    type: 'PRECIO',
    from: current.status,
    to: nextStatus,
    message: previousPrice === null ? `Precio del servicio: ${formatMoney(price)}` : `Precio cambiado de ${formatMoney(previousPrice)} a ${formatMoney(price)}`,
    userId: user.id,
    role: user.role
  });
  return { previousStatus: current.status, status: nextStatus, price, priceChanged: previousPrice !== price };
});

/** Confirmar el servicio (el cliente aceptó, p. ej. por teléfono) */
const confirmRequest = async (id, user, payload = {}) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (!['PENDIENTE', 'EN_EVALUACION'].includes(current.status)) throw new HomeServiceError('La solicitud ya fue confirmada o no está disponible', 409);
  const bodyPrice = parseMoney(payload.agreed_price, 'el precio del servicio');
  const price = bodyPrice ?? (current.agreed_price !== null ? Number(current.agreed_price) : (current.estimated_price !== null ? Number(current.estimated_price) : null));
  if (price === null) throw new HomeServiceError('Coordina e ingresa el precio antes de confirmar el servicio');
  await client.query(`
    UPDATE home_service_requests
    SET status = 'CONFIRMADO', agreed_price = $2, confirmed_at = NOW(), confirmed_by = $3,
        user_id_modification = $3, date_time_modification = NOW()
    WHERE id = $1
  `, [id, price, user.id]);
  await addEvent(client, id, {
    type: 'ESTADO', from: current.status, to: 'CONFIRMADO',
    message: `Servicio confirmado por ${formatMoney(price)}`,
    userId: user.id, role: user.role
  });
  return { previousStatus: current.status, price };
});

const findActiveWorker = async (client, workerId) => {
  const { rows } = await client.query(`
    SELECT u.id, u.full_name FROM users u JOIN roles ro ON ro.id = u.role_id
    WHERE u.id = $1 AND u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR'
  `, [workerId]);
  if (!rows[0]) throw new HomeServiceError('Selecciona un trabajador activo');
  return rows[0];
};

/** Programar fecha/horario y asignar (o reasignar / quitar) al trabajador responsable */
const scheduleRequest = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (!['CONFIRMADO', 'ASIGNADO'].includes(current.status)) {
    throw new HomeServiceError(current.status === 'PENDIENTE' || current.status === 'EN_EVALUACION'
      ? 'Primero confirma el servicio con el cliente'
      : 'El servicio ya está en atención y no se puede reprogramar', 409);
  }
  const settings = await getSettings(client);
  if (!isValidDate(payload.scheduled_date)) throw new HomeServiceError('Selecciona la fecha de atención');
  if (payload.scheduled_date < limaToday()) throw new HomeServiceError('La fecha de atención no puede ser anterior a hoy');
  const slot = settings.time_slots.find((s) => s.code === payload.scheduled_slot);
  if (!slot) throw new HomeServiceError('Selecciona el horario de atención');
  let time = null;
  if (payload.scheduled_time) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(payload.scheduled_time))) throw new HomeServiceError('La hora no es válida');
    time = String(payload.scheduled_time);
  }

  const workerId = toInt(payload.worker_id);
  const worker = workerId ? await findActiveWorker(client, workerId) : null;
  const nextStatus = worker ? 'ASIGNADO' : 'CONFIRMADO';
  const previousWorkerId = current.worker_id;
  const workerChanged = (previousWorkerId || null) !== (worker?.id || null);

  await client.query(`
    UPDATE home_service_requests
    SET scheduled_date = $2::date, scheduled_slot = $3, scheduled_slot_label = $4, scheduled_time = $5::time,
        worker_id = $6::int, status = $7::varchar,
        assigned_by = CASE WHEN $8::boolean THEN $9::int ELSE assigned_by END,
        assigned_at = CASE WHEN $8::boolean THEN (CASE WHEN $6::int IS NULL THEN NULL ELSE NOW() END) ELSE assigned_at END,
        user_id_modification = $9::int, date_time_modification = NOW()
    WHERE id = $1
  `, [id, payload.scheduled_date, slot.code, slotLabel(slot), time, worker?.id || null, nextStatus, workerChanged, user.id]);

  const when = `${formatDateEs(payload.scheduled_date)} · ${slot.label}${time ? ` ${time}` : ''}`;
  let message = `Programado para el ${when}`;
  if (workerChanged) message += worker ? ` · asignado a ${worker.full_name}` : ' · sin trabajador asignado';
  await addEvent(client, id, {
    type: workerChanged ? 'ASIGNACION' : 'PROGRAMACION',
    from: current.status,
    to: nextStatus,
    message,
    userId: user.id,
    role: user.role
  });

  return {
    previousStatus: current.status,
    status: nextStatus,
    workerChanged,
    previousWorkerId,
    workerId: worker?.id || null,
    scheduleChanged: current.scheduled_date === null
      || String(current.scheduled_slot || '') !== slot.code
      || current.scheduled_time !== (time ? `${time}:00` : null)
      || toLimaDateString(current.scheduled_date) !== payload.scheduled_date
  };
});

// La columna DATE llega como Date local del servidor: se compara como YYYY-MM-DD
const toLimaDateString = (value) => {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

/** Cancelar (Gerencia / Base) indicando el motivo */
const cancelByStaff = async (id, user, reasonIn) => withTransaction(async (client) => {
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 3) throw new HomeServiceError('Indica el motivo de la cancelación');
  const current = await lockRequest(client, id);
  if (FINAL_STATUSES.includes(current.status)) throw new HomeServiceError('La solicitud ya está finalizada o cancelada', 409);
  if (Number(current.amount_paid) > 0) throw new HomeServiceError('La solicitud tiene pagos registrados: Gerencia debe anularlos antes de cancelar', 409);
  await client.query(`
    UPDATE home_service_requests
    SET status = 'CANCELADO', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3,
        user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id, reason]);
  await addEvent(client, id, { type: 'ESTADO', from: current.status, to: 'CANCELADO', message: `Cancelado: ${reason}`, userId: user.id, role: user.role });
  return { previousStatus: current.status, workerId: current.worker_id, reason };
});

/** Notas internas de coordinación (no las ve el cliente) */
const updateStaffNotes = async (id, user, notesIn) => {
  const notes = cleanMultiline(notesIn, 1500) || null;
  const { rowCount } = await pool.query(`
    UPDATE home_service_requests SET staff_notes = $2, user_id_modification = $3, date_time_modification = NOW()
    WHERE id = $1
  `, [id, notes, user.id]);
  if (!rowCount) throw new HomeServiceError('Solicitud no encontrada', 404);
};

const normalizeMaterials = (input) => {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new HomeServiceError('La lista de materiales no es válida');
  if (input.length > 30) throw new HomeServiceError('Máximo 30 materiales por servicio');
  return input
    .map((item) => ({
      name: cleanText(item?.name, 80),
      quantity: cleanText(item?.quantity, 30),
      cost: parseMoney(item?.cost, `el costo de "${cleanText(item?.name, 80) || 'material'}"`) ?? 0
    }))
    .filter((item) => item.name);
};

/** Gastos del servicio (materiales y otros costos) para el reporte de utilidad — solo GERENTE */
const updateCosts = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (current.status === 'CANCELADO') throw new HomeServiceError('La solicitud está cancelada', 409);
  const materials = payload.materials === undefined ? current.materials : normalizeMaterials(payload.materials);
  const materialsCost = round2(materials.reduce((sum, m) => sum + Number(m.cost || 0), 0));
  const otherCosts = parseMoney(payload.other_costs, 'los otros costos') ?? 0;
  const otherNote = cleanText(payload.other_costs_note, 200) || null;
  await client.query(`
    UPDATE home_service_requests
    SET materials = $2::jsonb, materials_cost = $3, other_costs = $4, other_costs_note = $5,
        user_id_modification = $6, date_time_modification = NOW()
    WHERE id = $1
  `, [id, JSON.stringify(materials), materialsCost, otherCosts, otherNote, user.id]);
  await addEvent(client, id, {
    type: 'COSTOS',
    message: `Gastos actualizados: materiales ${formatMoney(materialsCost)} · otros ${formatMoney(otherCosts)}`,
    userId: user.id,
    role: user.role
  });
});

// ------------------------------------------------------------
// Pagos (entran a la caja abierta de quien recibió el dinero)
// ------------------------------------------------------------

/**
 * Suma un cobro de servicio al saldo de la caja (mismo efecto que un cobro: sube el
 * ingreso y el esperado del método de pago). El pago queda vinculado a la caja en
 * home_service_payments.cash_register_id y se lista en sus movimientos.
 */
const addIncomeToRegister = async (client, cashRegisterId, method, amount) => {
  const { rowCount } = await client.query(`
    UPDATE cash_register_balances
    SET sales_amount = sales_amount + $3,
        expected_amount = opening_amount + sales_amount + $3 - expenses_amount
    WHERE cash_register_id = $1 AND payment_method = $2 AND status = 'active'
  `, [cashRegisterId, method, amount]);
  if (!rowCount) {
    await client.query(`
      INSERT INTO cash_register_balances (cash_register_id, payment_method, opening_amount, sales_amount, expenses_amount, expected_amount, status)
      VALUES ($1, $2, 0, $3, 0, $3, 'active')
    `, [cashRegisterId, method, amount]);
  }
  await client.query(`
    UPDATE cash_registers SET total_sales = total_sales + $2, total_expected = total_expected + $2 WHERE id = $1
  `, [cashRegisterId, amount]);
};

const removeIncomeFromRegister = async (client, cashRegisterId, method, amount) => {
  await client.query(`
    UPDATE cash_register_balances
    SET sales_amount = sales_amount - $3,
        expected_amount = opening_amount + sales_amount - $3 - expenses_amount
    WHERE cash_register_id = $1 AND payment_method = $2 AND status = 'active'
  `, [cashRegisterId, method, amount]);
  await client.query(`
    UPDATE cash_registers SET total_sales = total_sales - $2, total_expected = total_expected - $2 WHERE id = $1
  `, [cashRegisterId, amount]);
};

const validatePaymentInput = (payment, current) => {
  const method = String(payment?.payment_method || payment?.method || '').toUpperCase();
  if (!PAYMENT_METHODS.includes(method)) throw new HomeServiceError('Selecciona el método de pago');
  const amount = parseMoney(payment?.amount, 'el monto recibido', { allowNull: false, min: 0.01 });
  const price = current.agreed_price !== null ? Number(current.agreed_price) : (current.estimated_price !== null ? Number(current.estimated_price) : null);
  if (price !== null) {
    const due = round2(price - Number(current.amount_paid || 0));
    if (amount > due + 0.005) {
      throw new HomeServiceError(due > 0
        ? `El monto supera lo pendiente de pago (${formatMoney(due)})`
        : 'El servicio ya está pagado', 409);
    }
  }
  return {
    method,
    amount,
    operationNumber: cleanText(payment?.operation_number, 40) || null,
    notes: cleanText(payment?.notes, 300) || null
  };
};

const insertPayment = async (client, requestId, { method, amount, operationNumber, notes }, { cashRegisterId, receivedBy, userId }) => {
  if (cashRegisterId) await addIncomeToRegister(client, cashRegisterId, method, amount);
  const { rows } = await client.query(`
    INSERT INTO home_service_payments (request_id, amount, payment_method, cash_register_id, received_by, operation_number, notes, user_id_registration)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id
  `, [requestId, amount, method, cashRegisterId || null, receivedBy || null, operationNumber, notes, userId]);
  await client.query(`
    UPDATE home_service_requests SET amount_paid = amount_paid + $2, date_time_modification = NOW() WHERE id = $1
  `, [requestId, amount]);
  return rows[0].id;
};

/**
 * Registrar un pago desde Gerencia / Base (p. ej. el cliente pagó después).
 * Con cash_register_user_id entra a la caja abierta de ese trabajador; sin él queda
 * como pago directo a la empresa (transferencia a la cuenta, efectivo en oficina).
 */
const registerPayment = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (current.status !== 'FINALIZADO') throw new HomeServiceError('Los pagos se registran cuando el servicio está finalizado', 409);
  const input = validatePaymentInput(payload, current);
  const registerUserId = toInt(payload.cash_register_user_id);
  let cashRegisterId = null;
  if (registerUserId) {
    cashRegisterId = await cashRegisterModel.requireOpenRegisterForCollection(registerUserId, client);
  }
  await insertPayment(client, id, input, { cashRegisterId, receivedBy: registerUserId, userId: user.id });
  await addEvent(client, id, {
    type: 'PAGO',
    message: `Pago registrado: ${formatMoney(input.amount)} (${input.method})${cashRegisterId ? '' : ' · directo a la empresa'}`,
    userId: user.id,
    role: user.role
  });
  return { amount: input.amount, method: input.method };
});

/** Anular un pago (solo GERENTE). Si entró a una caja, la caja debe seguir abierta. */
const voidPayment = async (paymentId, user, reasonIn) => withTransaction(async (client) => {
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 3) throw new HomeServiceError('Indica el motivo de la anulación');
  const { rows } = await client.query('SELECT * FROM home_service_payments WHERE id = $1 FOR UPDATE', [paymentId]);
  const payment = rows[0];
  if (!payment) throw new HomeServiceError('Pago no encontrado', 404);
  if (payment.status !== 'active') throw new HomeServiceError('El pago ya está anulado', 409);
  await lockRequest(client, payment.request_id);
  if (payment.cash_register_id) {
    const { rows: regRows } = await client.query(
      'SELECT register_status, register_number FROM cash_registers WHERE id = $1 FOR UPDATE',
      [payment.cash_register_id]
    );
    if (regRows[0]?.register_status !== 'ABIERTA') {
      throw new HomeServiceError(`La caja ${regRows[0]?.register_number || ''} ya fue cerrada: el pago no se puede anular. Regístralo como ajuste en la caja.`, 409);
    }
    await removeIncomeFromRegister(client, payment.cash_register_id, payment.payment_method, Number(payment.amount));
  }
  await client.query(`
    UPDATE home_service_payments SET status = 'void', void_reason = $2, voided_by = $3, voided_at = NOW() WHERE id = $1
  `, [paymentId, reason, user.id]);
  await client.query(`
    UPDATE home_service_requests SET amount_paid = GREATEST(0, amount_paid - $2), date_time_modification = NOW() WHERE id = $1
  `, [payment.request_id, payment.amount]);
  await addEvent(client, payment.request_id, {
    type: 'PAGO',
    message: `Pago anulado: ${formatMoney(payment.amount)} (${payment.payment_method}) · ${reason}`,
    userId: user.id,
    role: user.role
  });
  return { requestId: payment.request_id };
});

// ------------------------------------------------------------
// Trabajador (App del repartidor)
// ------------------------------------------------------------

const WORKER_FIELDS = (row) => ({
  ...row,
  // El trabajador no necesita las notas internas ni los costos de Gerencia
  staff_notes: undefined,
  other_costs: undefined,
  other_costs_note: undefined
});

const listForWorker = async (workerId, scope = 'active') => {
  const isHistory = scope === 'history';
  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    WHERE r.worker_id = $1
      AND ${isHistory ? `r.status IN ('FINALIZADO', 'CANCELADO')` : `r.status IN ('ASIGNADO', 'EN_CAMINO', 'EN_PROCESO')`}
    ORDER BY ${isHistory
      ? 'COALESCE(r.finished_at, r.cancelled_at, r.date_time_registration) DESC'
      : `CASE r.status WHEN 'EN_PROCESO' THEN 0 WHEN 'EN_CAMINO' THEN 1 ELSE 2 END, r.scheduled_date ASC NULLS LAST, r.scheduled_time ASC NULLS LAST, r.id ASC`}
    LIMIT ${isHistory ? 60 : 100}
  `, [workerId]);
  return rows.map((row) => WORKER_FIELDS(decorate(row)));
};

const getForWorker = async (workerId, id) => {
  const row = await getRequestRow(id);
  if (!row || row.worker_id !== workerId) throw new HomeServiceError('Este servicio no está asignado a ti', 404);
  const payments = await getPayments(id);
  return { ...WORKER_FIELDS(row), payments: payments.filter((p) => p.status === 'active') };
};

const lockWorkerRequest = async (client, id, workerId) => {
  const current = await lockRequest(client, id);
  if (current.worker_id !== workerId) throw new HomeServiceError('Este servicio ya no está asignado a ti', 403);
  return current;
};

const markOnTheWay = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'ASIGNADO') throw new HomeServiceError('El servicio no está en estado Asignado', 409);
  await client.query(`
    UPDATE home_service_requests SET status = 'EN_CAMINO', on_the_way_at = NOW(), user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ESTADO', from: 'ASIGNADO', to: 'EN_CAMINO', message: 'El trabajador va en camino', userId: user.id, role: user.role });
  return { previousStatus: 'ASIGNADO' };
});

const startService = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (!['ASIGNADO', 'EN_CAMINO'].includes(current.status)) throw new HomeServiceError('El servicio no se puede iniciar en su estado actual', 409);
  await client.query(`
    UPDATE home_service_requests SET status = 'EN_PROCESO', started_at = NOW(), user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ESTADO', from: current.status, to: 'EN_PROCESO', message: 'Servicio iniciado', userId: user.id, role: user.role });
  return { previousStatus: current.status };
});

const addWorkerPhoto = async (id, user, slotIn, file) => {
  const slot = String(slotIn || '').toUpperCase();
  const column = PHOTO_SLOTS[slot];
  if (!column) throw new HomeServiceError('Indica si la foto es del antes o del después');
  if (!file) throw new HomeServiceError('No se recibió la imagen');

  // Validación previa (antes de subir a S3)
  const pre = await getRequestRow(id);
  if (!pre || pre.worker_id !== user.id) throw new HomeServiceError('Este servicio no está asignado a ti', 403);
  if (pre.status !== 'EN_PROCESO') throw new HomeServiceError('Las fotos se registran con el servicio iniciado', 409);
  if ((pre[column] || []).length >= MAX_PHOTOS_PER_SLOT) throw new HomeServiceError(`Máximo ${MAX_PHOTOS_PER_SLOT} fotos del ${slot === 'ANTES' ? 'antes' : 'después'}`, 409);

  const url = await uploadImage(`home_services/request_${id}/${slot.toLowerCase()}`, file);
  return withTransaction(async (client) => {
    const current = await lockWorkerRequest(client, id, user.id);
    if (current.status !== 'EN_PROCESO') throw new HomeServiceError('Las fotos se registran con el servicio iniciado', 409);
    const list = Array.isArray(current[column]) ? current[column] : [];
    if (list.length >= MAX_PHOTOS_PER_SLOT) throw new HomeServiceError(`Máximo ${MAX_PHOTOS_PER_SLOT} fotos por grupo`, 409);
    const next = [...list, { url, at: new Date().toISOString() }];
    await client.query(`UPDATE home_service_requests SET ${column} = $2::jsonb, date_time_modification = NOW() WHERE id = $1`, [id, JSON.stringify(next)]);
    return { slot, url, photos: next };
  });
};

const removeWorkerPhoto = async (id, user, slotIn, url) => withTransaction(async (client) => {
  const slot = String(slotIn || '').toUpperCase();
  const column = PHOTO_SLOTS[slot];
  if (!column) throw new HomeServiceError('Foto no válida');
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'EN_PROCESO') throw new HomeServiceError('Solo se pueden quitar fotos con el servicio en proceso', 409);
  const list = Array.isArray(current[column]) ? current[column] : [];
  const next = list.filter((photo) => photo.url !== url);
  await client.query(`UPDATE home_service_requests SET ${column} = $2::jsonb, date_time_modification = NOW() WHERE id = $1`, [id, JSON.stringify(next)]);
  return { slot, photos: next };
});

/** Finalizar: materiales, observaciones y pago recibido (entra a la caja abierta del trabajador) */
const finishService = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'EN_PROCESO') throw new HomeServiceError('Primero marca «Servicio iniciado»', 409);
  if (!Array.isArray(current.after_photos) || current.after_photos.length === 0) {
    throw new HomeServiceError('Agrega al menos una foto de cómo quedó la cocina (después)');
  }
  const materials = normalizeMaterials(payload.materials);
  const materialsCost = round2(materials.reduce((sum, m) => sum + Number(m.cost || 0), 0));
  const workerNotes = cleanMultiline(payload.worker_notes, 1500) || null;

  let payment = null;
  const paymentIn = payload.payment || {};
  if (paymentIn.received === true) {
    const input = validatePaymentInput(paymentIn, current);
    const cashRegisterId = await cashRegisterModel.requireOpenRegisterForCollection(
      user.id,
      client,
      'Tu caja está cerrada. Abre tu caja para registrar el cobro, o marca «No cobré» si el cliente pagará después.'
    );
    await insertPayment(client, id, input, { cashRegisterId, receivedBy: user.id, userId: user.id });
    payment = input;
  }

  await client.query(`
    UPDATE home_service_requests
    SET status = 'FINALIZADO', finished_at = NOW(), materials = $2::jsonb, materials_cost = $3, worker_notes = $4,
        user_id_modification = $5, date_time_modification = NOW()
    WHERE id = $1
  `, [id, JSON.stringify(materials), materialsCost, workerNotes, user.id]);
  await addEvent(client, id, {
    type: 'ESTADO', from: 'EN_PROCESO', to: 'FINALIZADO',
    message: payment ? `Servicio finalizado · cobró ${formatMoney(payment.amount)} (${payment.method})` : 'Servicio finalizado · pago pendiente',
    userId: user.id, role: user.role
  });
  return { payment };
});

// ------------------------------------------------------------
// Reportes (Gerencia)
// ------------------------------------------------------------

const getReports = async (query = {}) => {
  const today = limaToday();
  const dateTo = isValidDate(query.date_to) ? query.date_to : today;
  const dateFrom = isValidDate(query.date_from) ? query.date_from : `${dateTo.slice(0, 7)}-01`;
  if (dateFrom > dateTo) throw new HomeServiceError('La fecha inicial no puede ser mayor que la final');
  const params = [dateFrom, dateTo];
  const finishedWhere = `r.status = 'FINALIZADO' AND (r.finished_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date`;
  const priceExpr = 'COALESCE(r.agreed_price, r.estimated_price, 0)';

  const [requests, finished, collected, byCleaning, byKitchen, byWorker, series, pending, byMethod] = await Promise.all([
    pool.query(`
      SELECT r.status, COUNT(*)::int AS count
      FROM home_service_requests r
      WHERE (r.date_time_registration AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date
      GROUP BY r.status
    `, params),
    pool.query(`
      SELECT COUNT(*)::int AS count,
             COALESCE(SUM(${priceExpr}), 0) AS billed,
             COALESCE(SUM(r.materials_cost), 0) AS materials,
             COALESCE(SUM(r.other_costs), 0) AS other_costs
      FROM home_service_requests r WHERE ${finishedWhere}
    `, params),
    pool.query(`
      SELECT COALESCE(SUM(p.amount), 0) AS collected, COUNT(*)::int AS payments
      FROM home_service_payments p
      WHERE p.status = 'active' AND (p.paid_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date
    `, params),
    pool.query(`
      SELECT r.cleaning_type AS code, MAX(r.cleaning_type_label) AS label, COUNT(*)::int AS count,
             COALESCE(SUM(${priceExpr}), 0) AS billed,
             COALESCE(SUM(r.materials_cost + r.other_costs), 0) AS costs
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY r.cleaning_type ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT r.kitchen_type AS code, MAX(r.kitchen_type_label) AS label, COUNT(*)::int AS count,
             COALESCE(SUM(${priceExpr}), 0) AS billed
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY r.kitchen_type ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT r.worker_id AS id, COALESCE(MAX(w.full_name), 'Sin trabajador') AS name, COUNT(*)::int AS count,
             COALESCE(SUM(${priceExpr}), 0) AS billed,
             COALESCE(SUM(r.materials_cost + r.other_costs), 0) AS costs,
             COALESCE(SUM(r.amount_paid), 0) AS paid
      FROM home_service_requests r LEFT JOIN users w ON w.id = r.worker_id
      WHERE ${finishedWhere}
      GROUP BY r.worker_id ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT to_char((r.finished_at AT TIME ZONE 'America/Lima')::date, 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS count, COALESCE(SUM(${priceExpr}), 0) AS billed,
             COALESCE(SUM(r.materials_cost + r.other_costs), 0) AS costs
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY 1 ORDER BY 1
    `, params),
    pool.query(`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(${priceExpr} - r.amount_paid), 0) AS amount
      FROM home_service_requests r
      WHERE r.status = 'FINALIZADO' AND ${priceExpr} - r.amount_paid > 0.005
    `),
    pool.query(`
      SELECT p.payment_method AS method, COALESCE(SUM(p.amount), 0) AS amount, COUNT(*)::int AS count
      FROM home_service_payments p
      WHERE p.status = 'active' AND (p.paid_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date
      GROUP BY p.payment_method ORDER BY amount DESC
    `, params)
  ]);

  const statusCounts = Object.fromEntries(Object.keys(STATUS_LABELS).map((s) => [s, 0]));
  for (const row of requests.rows) statusCounts[row.status] = row.count;
  const f = finished.rows[0];
  const billed = round2(f.billed);
  const costs = round2(Number(f.materials) + Number(f.other_costs));
  const num = (rows, keys) => rows.map((row) => {
    const out = { ...row };
    for (const k of keys) out[k] = round2(row[k]);
    return out;
  });

  return {
    range: { date_from: dateFrom, date_to: dateTo },
    requests: {
      total: Object.values(statusCounts).reduce((a, b) => a + b, 0),
      by_status: statusCounts
    },
    finished: {
      count: f.count,
      billed,
      materials: round2(f.materials),
      other_costs: round2(f.other_costs),
      costs,
      profit: round2(billed - costs),
      margin: billed > 0 ? round2(((billed - costs) / billed) * 100) : 0,
      average_ticket: f.count ? round2(billed / f.count) : 0
    },
    collected: { amount: round2(collected.rows[0].collected), payments: collected.rows[0].payments },
    pending_collection: { count: pending.rows[0].count, amount: round2(pending.rows[0].amount) },
    by_cleaning_type: num(byCleaning.rows, ['billed', 'costs']).map((r) => ({ ...r, profit: round2(r.billed - r.costs) })),
    by_kitchen_type: num(byKitchen.rows, ['billed']),
    by_worker: num(byWorker.rows, ['billed', 'costs', 'paid']).map((r) => ({ ...r, profit: round2(r.billed - r.costs) })),
    by_method: num(byMethod.rows, ['amount']),
    series: num(series.rows, ['billed', 'costs']).map((r) => ({ ...r, profit: round2(r.billed - r.costs) }))
  };
};

module.exports = {
  HomeServiceError,
  STATUS_LABELS,
  PAYMENT_METHODS,
  // configuración
  getSettings,
  updateSettings,
  getClientCatalog,
  // lecturas
  getRequestRow,
  getRequestDetail,
  listRequests,
  listCustomerHistory,
  listWorkers,
  // cliente
  listForCustomer,
  getForCustomer,
  createRequest,
  acceptPrice,
  cancelByCustomer,
  // gerencia / base
  startEvaluation,
  setPrice,
  confirmRequest,
  scheduleRequest,
  cancelByStaff,
  updateStaffNotes,
  updateCosts,
  registerPayment,
  voidPayment,
  // trabajador
  listForWorker,
  getForWorker,
  markOnTheWay,
  startService,
  addWorkerPhoto,
  removeWorkerPhoto,
  finishService,
  // reportes
  getReports,
  // utilidades (pruebas)
  lookupRate,
  limaToday,
  addDays
};
