const crypto = require('crypto');
const s3Service = require('../services/s3Service');
const cashRegisterModel = require('./cashRegisterModel');
const { normalizeSql, searchConditions, digitsSql } = require('../utils/textSearch');
const {
  pool,
  HomeServiceError,
  SERVICE_KINDS,
  KIND_CODES,
  kindLabel,
  kindNoun,
  STATUS_LABELS,
  FINAL_STATUSES,
  WORKER_BUSY_STATUSES,
  LABOR_MODES,
  cleanText,
  cleanMultiline,
  round2,
  parseMoney,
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
  getSettings
} = require('./homeServiceShared');
const availability = require('./homeServiceAvailability');
const costs = require('./homeServiceCostModel');

// ============================================================
// SERVICIOS A DOMICILIO
//   · Mantenimiento y Reparación de cocina (MR-00001)
//   · Lavado de Cocina (LC-00001)
//
// Flujo de estados:
//   PENDIENTE ──► EN_EVALUACION ──► CONFIRMADO ──► ASIGNADO ──► EN_CAMINO ──► EN_DOMICILIO ──► EN_PROCESO ──► FINALIZADO
//        └──────────────┴──────────────┴──────────────┴─────────────┴──────────────┴──────────────┴──► CANCELADO (con motivo)
//
// - El cliente solicita el lavado desde la App (con o sin precio: si no hay tarifa queda "por cotizar").
// - Gerencia / Base generan servicios desde el sistema (origin OFICINA): ya coordinados con el
//   cliente, nacen CONFIRMADO y se PUBLICAN (un repartidor habilitado los acepta desde su App)
//   o se ASIGNAN directamente a un repartidor.
// - Aceptar un servicio publicado es atómico: la fila se bloquea (FOR UPDATE) y la actualización
//   exige worker_id IS NULL, así que de dos repartidores que aceptan a la vez solo uno lo obtiene.
//   Un bloqueo por repartidor (advisory lock) evita que él mismo acepte dos servicios que se cruzan.
// - El repartidor confirma la atención, marca En camino → Llegué al domicilio → Servicio iniciado,
//   registra productos e insumos (con aprobación cuando corresponde), fotos del antes y después,
//   el trabajo realizado, ayudante y horas, y finaliza con el cobro (entra a su caja abierta).
// - Si no puede atenderlo, lo devuelve indicando el motivo y Gerencia/Base lo reasignan.
// - Las tarifas generales y los costos los define solo el GERENTE.
// ============================================================

// Hasta dónde puede cancelar el cliente desde su App (antes de tener trabajador asignado)
const CUSTOMER_CANCELLABLE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO'];
// Hasta dónde puede cambiar el precio cada rol
const PRICE_EDITABLE_BY_BASE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO', 'ASIGNADO'];
const PRICE_EDITABLE_BY_GERENTE = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO', 'EN_PROCESO', 'FINALIZADO'];
// El repartidor puede devolver el servicio mientras no lo haya iniciado
const WORKER_RETURNABLE = ['ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO'];
const WORKER_PHOTO_STATUSES = ['EN_DOMICILIO', 'EN_PROCESO'];

// Métodos con los que se puede cobrar un servicio (dinero real; sin crédito, mixto ni FISE)
const PAYMENT_METHODS = ['EFECTIVO', 'YAPE', 'PLIN', 'TRANSFERENCIA'];
const PHOTO_SLOTS = { ANTES: 'before_photos', DESPUES: 'after_photos' };
const MAX_PHOTOS_PER_SLOT = 6;
const MAX_OPEN_REQUESTS_PER_CUSTOMER = 5;
const REPORT_GROUPS = ['day', 'week', 'month', 'year'];
// Espacio de nombres del bloqueo por repartidor al aceptar servicios
const ACCEPT_LOCK_NAMESPACE = 731016;

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------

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

// ------------------------------------------------------------
// Configuración (tarifas, catálogos, mano de obra, aprobaciones)
// ------------------------------------------------------------

/** Tarifa configurada para la combinación (número) o null = por cotizar */
const lookupRate = (settings, kitchenCode, cleaningCode) => {
  const value = settings.rates?.[kitchenCode]?.[cleaningCode];
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? round2(n) : null;
};

const slotLabel = (slot) => (slot ? [slot.label, slot.range].filter(Boolean).join(' (') + (slot.range ? ')' : '') : '');

/** Horario configurado que contiene la hora (para mostrar Mañana/Tarde) */
const slotForTime = (settings, time) => {
  const minutes = timeToMinutes(time);
  if (minutes === null) return null;
  return settings.time_slots.find((s) => s.active !== false && s.start && s.end
    && minutes >= timeToMinutes(s.start) && minutes < timeToMinutes(s.end)) || null;
};

/** Valida una lista de catálogo conservando los códigos existentes */
const normalizeCatalogList = (input, previous, {
  name, max, withDescription = false, withRange = false, withDetail = false, withPrice = false, withTimes = false, allowEmpty = false
}) => {
  if (!Array.isArray(input) || (input.length === 0 && !allowEmpty)) throw new HomeServiceError(`Agrega al menos un ${name}`);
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
    if (withPrice) out.price = parseMoney(item?.price, `el precio de "${label}"`);
    if (withTimes) {
      const start = cleanText(item?.start, 5);
      const end = cleanText(item?.end, 5);
      if (start || end) {
        if (!isValidTime(start) || !isValidTime(end) || timeToMinutes(end) <= timeToMinutes(start)) {
          throw new HomeServiceError(`Revisa la hora de inicio y fin del horario "${label}"`);
        }
        out.start = start;
        out.end = end;
      }
    }
    return out;
  });
};

const updateSettings = async (payload, userId) => {
  const current = await getSettings();
  const kitchenTypes = normalizeCatalogList(payload.kitchen_types ?? current.kitchen_types, current.kitchen_types, { name: 'tipo de cocina', max: 20, withDetail: true });
  const cleaningTypes = normalizeCatalogList(payload.cleaning_types ?? current.cleaning_types, current.cleaning_types, { name: 'tipo de limpieza', max: 12, withDescription: true });
  const timeSlots = normalizeCatalogList(payload.time_slots ?? current.time_slots, current.time_slots, { name: 'horario', max: 6, withRange: true, withTimes: true });
  const maintenanceTypes = normalizeCatalogList(payload.maintenance_types ?? current.maintenance_types, current.maintenance_types, { name: 'tipo de trabajo de mantenimiento', max: 20, withDescription: true, withPrice: true });
  const zones = normalizeCatalogList(payload.zones ?? current.zones, current.zones, { name: 'zona', max: 40, allowEmpty: true });

  const isEnabled = payload.is_enabled === undefined ? current.is_enabled : payload.is_enabled === true;
  if (isEnabled) {
    if (!kitchenTypes.some((k) => k.active)) throw new HomeServiceError('Deja activo al menos un tipo de cocina');
    if (!cleaningTypes.some((c) => c.active)) throw new HomeServiceError('Deja activo al menos un tipo de limpieza');
    if (!timeSlots.some((s) => s.active)) throw new HomeServiceError('Deja activo al menos un horario');
  }
  if (!maintenanceTypes.some((t) => t.active)) throw new HomeServiceError('Deja activo al menos un tipo de trabajo de mantenimiento');

  // Tarifas de lavado: solo combinaciones existentes; vacío = por cotizar. Se leen con el código que
  // envió el formulario (una opción nueva llega con un código temporal y aquí recibe el definitivo).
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

  // Duración estimada, mano de obra y aprobaciones por tipo de servicio
  const durations = {};
  const laborRates = {};
  const approvalRules = {};
  for (const kind of KIND_CODES) {
    const minutes = payload.durations?.[kind] === undefined ? current.durations[kind] : Number(payload.durations[kind]);
    if (!Number.isInteger(minutes) || minutes < 15 || minutes > 720) throw new HomeServiceError(`La duración de ${kindNoun(kind)} debe estar entre 15 y 720 minutos`);
    durations[kind] = minutes;

    const rateIn = payload.labor_rates?.[kind] ?? current.labor_rates[kind];
    const mode = LABOR_MODES.includes(rateIn?.mode) ? rateIn.mode : 'FIJO';
    laborRates[kind] = {
      mode,
      technician_rate: parseMoney(rateIn?.technician_rate, `la tarifa del técnico (${kindNoun(kind)})`),
      helper_rate: parseMoney(rateIn?.helper_rate, `la tarifa del ayudante (${kindNoun(kind)})`)
    };

    const ruleIn = payload.approval_rules?.[kind] ?? current.approval_rules[kind];
    approvalRules[kind] = { inventory: ruleIn?.inventory === true };
  }

  const buffer = payload.travel_buffer_minutes === undefined ? current.travel_buffer_minutes : Number(payload.travel_buffer_minutes);
  if (!Number.isInteger(buffer) || buffer < 0 || buffer > 180) throw new HomeServiceError('El tiempo de traslado debe estar entre 0 y 180 minutos');

  let warehouseId = current.items_warehouse_id;
  if (payload.items_warehouse_id !== undefined) {
    warehouseId = toInt(payload.items_warehouse_id);
    if (warehouseId) {
      const { rows } = await pool.query("SELECT id FROM warehouses WHERE id = $1 AND status = 'active'", [warehouseId]);
      if (!rows[0]) throw new HomeServiceError('El almacén elegido no está activo');
    }
  }

  await pool.query(`
    UPDATE home_service_settings
    SET is_enabled = $1, kitchen_types = $2::jsonb, cleaning_types = $3::jsonb, rates = $4::jsonb,
        time_slots = $5::jsonb, min_days_ahead = $6, max_days_ahead = $7, price_note = $8,
        maintenance_types = $9::jsonb, zones = $10::jsonb, durations = $11::jsonb, labor_rates = $12::jsonb,
        approval_rules = $13::jsonb, travel_buffer_minutes = $14, items_warehouse_id = $15,
        user_id_modification = $16, date_time_modification = NOW()
    WHERE id = 1
  `, [isEnabled, JSON.stringify(kitchenTypes), JSON.stringify(cleaningTypes), JSON.stringify(rates),
    JSON.stringify(timeSlots), minDays, maxDays, priceNote || null,
    JSON.stringify(maintenanceTypes), JSON.stringify(zones), JSON.stringify(durations), JSON.stringify(laborRates),
    JSON.stringify(approvalRules), buffer, warehouseId, userId]);
  return getSettings();
};

/** Zonas sugeridas para Generar servicio: las configuradas y las ya usadas */
const getZoneSuggestions = async (settings) => {
  const { rows } = await pool.query(`
    SELECT DISTINCT zone FROM (
      SELECT service_zone AS zone FROM home_service_requests WHERE service_zone IS NOT NULL AND service_zone <> ''
      UNION SELECT district FROM home_service_requests WHERE district IS NOT NULL AND district <> ''
    ) z
    ORDER BY zone
    LIMIT 80
  `);
  const configured = settings.zones.filter((z) => z.active !== false).map((z) => z.label);
  return [...new Set([...configured, ...rows.map((r) => r.zone)])];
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
    time_slots: settings.time_slots.filter((s) => s.active).map(({ code, label, range }) => ({ code, label, range })),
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
    w.phone AS worker_phone,
    (SELECT COUNT(*)::int FROM home_service_items i
      WHERE i.request_id = r.id AND i.status = 'active' AND i.approval_status = 'PENDIENTE') AS pending_approvals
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

/** Detalle del trabajo para listas: tipo de limpieza o tipo de mantenimiento */
const workLabelOf = (row) => (row.service_kind === 'MANTENIMIENTO_REPARACION'
  ? (row.work_type_label || 'Mantenimiento y reparación')
  : (row.cleaning_type_label || 'Lavado de cocina'));

const decorate = (row) => {
  if (!row) return row;
  const finalPrice = row.final_price === null || row.final_price === undefined ? null : Number(row.final_price);
  const paid = Number(row.amount_paid || 0);
  const itemsCost = Number(row.materials_cost || 0);
  const laborCost = Number(row.labor_cost || 0);
  const otherCosts = Number(row.other_costs || 0);
  const totalCost = round2(itemsCost + laborCost + otherCosts);
  const profit = finalPrice === null ? null : round2(finalPrice - totalCost);
  return {
    ...row,
    final_price: finalPrice,
    estimated_price: row.estimated_price === null || row.estimated_price === undefined ? null : Number(row.estimated_price),
    agreed_price: row.agreed_price === null || row.agreed_price === undefined ? null : Number(row.agreed_price),
    amount_paid: paid,
    materials_cost: itemsCost,
    items_cost: itemsCost,
    technician_labor_cost: Number(row.technician_labor_cost || 0),
    helper_labor_cost: Number(row.helper_labor_cost || 0),
    labor_cost: laborCost,
    labor_hours: row.labor_hours === null || row.labor_hours === undefined ? null : Number(row.labor_hours),
    other_costs: otherCosts,
    total_cost: totalCost,
    profit,
    margin: finalPrice > 0 ? round2((profit / finalPrice) * 100) : null,
    balance_due: finalPrice === null ? null : Math.max(0, round2(finalPrice - paid)),
    payment_status: paymentStatusOf(row),
    status_label: STATUS_LABELS[row.status] || row.status,
    kind_label: kindLabel(row.service_kind),
    work_label: workLabelOf(row),
    pending_approvals: Number(row.pending_approvals || 0),
    is_available: row.status === 'CONFIRMADO' && !row.worker_id && row.is_published === true,
    needs_assignment: row.status === 'CONFIRMADO' && !row.worker_id && row.is_published !== true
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
  const [events, payments, items, returnedBy] = await Promise.all([
    getEvents(id),
    getPayments(id),
    costs.listItems(id),
    request.last_returned_by
      ? pool.query('SELECT full_name FROM users WHERE id = $1', [request.last_returned_by]).then((r) => r.rows[0]?.full_name || null)
      : Promise.resolve(null)
  ]);
  return { ...request, events, payments, items, last_returned_by_name: returnedBy };
};

const buildListFilters = (filters, { skipStatus = false, skipQueue = false } = {}) => {
  const params = [];
  const where = [];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (!skipStatus && filters.status && filters.status !== 'TODAS') {
    if (filters.status === 'ABIERTAS') {
      where.push(`r.status NOT IN ('FINALIZADO', 'CANCELADO')`);
    } else if (filters.status === 'HISTORIAL') {
      where.push(`r.status IN ('FINALIZADO', 'CANCELADO')`);
    } else {
      const statuses = String(filters.status).split(',').filter((s) => STATUS_LABELS[s]);
      if (statuses.length) where.push(`r.status = ANY(${addParam(statuses)}::varchar[])`);
    }
  }
  if (!skipQueue && filters.queue) {
    if (filters.queue === 'DISPONIBLES') where.push(`r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND r.is_published`);
    if (filters.queue === 'POR_ASIGNAR') where.push(`r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND NOT r.is_published`);
    if (filters.queue === 'DEVUELTOS') where.push(`r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND r.return_count > 0`);
    if (filters.queue === 'APROBACIONES') {
      where.push(`EXISTS (SELECT 1 FROM home_service_items i WHERE i.request_id = r.id AND i.status = 'active' AND i.approval_status = 'PENDIENTE')`);
    }
  }
  if (KIND_CODES.includes(filters.service_kind)) where.push(`r.service_kind = ${addParam(filters.service_kind)}`);
  if (['APP', 'OFICINA'].includes(filters.origin)) where.push(`r.origin = ${addParam(filters.origin)}`);
  const workerId = toInt(filters.worker_id);
  if (workerId) where.push(`r.worker_id = ${addParam(workerId)}`);
  const customerId = toInt(filters.customer_id);
  if (customerId) where.push(`r.customer_id = ${addParam(customerId)}`);
  if (filters.cleaning_type) where.push(`r.cleaning_type = ${addParam(String(filters.cleaning_type).slice(0, 40))}`);
  if (filters.zone) where.push(`COALESCE(r.service_zone, r.district, '') ILIKE ${addParam(`%${String(filters.zone).slice(0, 80)}%`)}`);
  if (filters.payment === 'PENDIENTE') {
    where.push(`r.status = 'FINALIZADO' AND COALESCE(r.agreed_price, r.estimated_price, 0) - r.amount_paid > 0.005`);
  }
  if (isValidDate(filters.date_from)) where.push(`(r.date_time_registration AT TIME ZONE 'America/Lima')::date >= ${addParam(filters.date_from)}::date`);
  if (isValidDate(filters.date_to)) where.push(`(r.date_time_registration AT TIME ZONE 'America/Lima')::date <= ${addParam(filters.date_to)}::date`);
  if (isValidDate(filters.service_from)) where.push(`COALESCE(r.scheduled_date, r.preferred_date) >= ${addParam(filters.service_from)}::date`);
  if (isValidDate(filters.service_to)) where.push(`COALESCE(r.scheduled_date, r.preferred_date) <= ${addParam(filters.service_to)}::date`);

  if (filters.q) {
    const haystack = normalizeSql(`concat_ws(' ', r.code, cu.full_name, cu.phone, ${digitsSql('cu.phone')}, c.dni, r.address, r.district, r.contact_phone, w.full_name, r.kitchen_type_label, r.cleaning_type_label, r.work_type_label, r.service_zone)`);
    where.push(...searchConditions(filters.q, addParam, haystack));
  }

  return { params, where, addParam };
};

const FROM_JOINS = `
  FROM home_service_requests r
  JOIN customers c ON c.id = r.customer_id
  JOIN users cu ON cu.id = c.user_id
  LEFT JOIN users w ON w.id = r.worker_id
`;

const listRequests = async (filters = {}) => {
  const page = Math.max(1, toInt(filters.page) || 1);
  const limit = Math.min(100, Math.max(1, toInt(filters.limit) || 20));
  const { params, where, addParam } = buildListFilters(filters);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const order = filters.sort === 'service'
    ? 'COALESCE(r.scheduled_date, r.preferred_date) ASC NULLS LAST, r.scheduled_time ASC NULLS LAST, r.id ASC'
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
    SELECT COUNT(*)::int AS total ${FROM_JOINS}
    ${cWhere.length ? `WHERE ${cWhere.join(' AND ')}` : ''}
  `, cParams);

  // Contadores por estado con los demás filtros (para las pestañas)
  const { params: sParams, where: sWhere } = buildListFilters(filters, { skipStatus: true });
  const { rows: countRows } = await pool.query(`
    SELECT r.status, COUNT(*)::int AS count ${FROM_JOINS}
    ${sWhere.length ? `WHERE ${sWhere.join(' AND ')}` : ''}
    GROUP BY r.status
  `, sParams);

  // Colas de trabajo (publicados, por asignar, devueltos, aprobaciones) con los demás filtros
  const { params: qParams, where: qWhere } = buildListFilters({ ...filters, status: undefined }, { skipQueue: true });
  const { rows: queueRows } = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND r.is_published)::int AS disponibles,
      COUNT(*) FILTER (WHERE r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND NOT r.is_published)::int AS por_asignar,
      COUNT(*) FILTER (WHERE r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND r.return_count > 0)::int AS devueltos,
      COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM home_service_items i WHERE i.request_id = r.id AND i.status = 'active' AND i.approval_status = 'PENDIENTE'
      ))::int AS aprobaciones
    ${FROM_JOINS}
    ${qWhere.length ? `WHERE ${qWhere.join(' AND ')}` : ''}
  `, qParams);

  const counts = Object.fromEntries(Object.keys(STATUS_LABELS).map((s) => [s, 0]));
  for (const row of countRows) counts[row.status] = row.count;
  counts.ABIERTAS = Object.entries(counts).filter(([s]) => !FINAL_STATUSES.includes(s) && STATUS_LABELS[s]).reduce((sum, [, n]) => sum + n, 0);
  counts.HISTORIAL = counts.FINALIZADO + counts.CANCELADO;
  counts.TODAS = Object.entries(counts).filter(([s]) => STATUS_LABELS[s]).reduce((sum, [, n]) => sum + n, 0);

  const total = totalRows[0]?.total || 0;
  return {
    data: rows.map(decorate),
    counts,
    queues: {
      DISPONIBLES: queueRows[0]?.disponibles || 0,
      POR_ASIGNAR: queueRows[0]?.por_asignar || 0,
      DEVUELTOS: queueRows[0]?.devueltos || 0,
      APROBACIONES: queueRows[0]?.aprobaciones || 0
    },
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

/** Repartidores con habilitación, caja, situación y agenda (Gerencia / Base) */
const listWorkers = async (query = {}) => {
  const settings = await getSettings();
  return availability.listAvailability(query, settings);
};

// ------------------------------------------------------------
// Cliente (App)
// ------------------------------------------------------------

const CUSTOMER_FIELDS = (row) => {
  if (!row) return row;
  const showWorker = ['ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO', 'EN_PROCESO', 'FINALIZADO'].includes(row.status);
  return {
    id: row.id,
    code: row.code,
    service_kind: row.service_kind,
    kind_label: row.kind_label,
    work_label: row.work_label,
    origin: row.origin,
    status: row.status,
    status_label: row.status_label,
    kitchen_type: row.kitchen_type,
    kitchen_type_label: row.kitchen_type_label,
    kitchen_type_other: row.kitchen_type_other,
    cleaning_type: row.cleaning_type,
    cleaning_type_label: row.cleaning_type_label,
    work_type_label: row.work_type_label,
    work_description: row.work_description,
    address: row.address,
    district: row.district,
    reference: row.reference,
    contact_phone: row.contact_phone,
    preferred_date: row.preferred_date,
    preferred_slot: row.preferred_slot,
    preferred_slot_label: row.preferred_slot_label,
    photo_path: row.photo_path,
    notes: row.origin === 'OFICINA' ? null : row.notes,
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
    assigned_at: showWorker ? row.assigned_at : null,
    on_the_way_at: row.on_the_way_at,
    arrived_at: row.arrived_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    before_photos: row.status === 'FINALIZADO' ? row.before_photos : [],
    after_photos: row.status === 'FINALIZADO' ? row.after_photos : [],
    worker_notes: row.status === 'FINALIZADO' ? row.worker_notes : null,
    work_done: row.status === 'FINALIZADO' ? row.work_done : null,
    created_at: row.date_time_registration,
    can_cancel: CUSTOMER_CANCELLABLE.includes(row.status) && !row.worker_id,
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

/** Nueva solicitud de lavado desde la App del cliente */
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

  const id = await withTransaction(async (client) => {
    const { rows } = await client.query(`
      INSERT INTO home_service_requests (
        code, service_kind, origin, customer_id, status,
        kitchen_type, kitchen_type_label, kitchen_type_other,
        cleaning_type, cleaning_type_label,
        address, district, reference, latitude, longitude, uses_registered_address, contact_phone,
        preferred_date, preferred_slot, preferred_slot_label, photo_path, notes,
        estimated_price, requires_quote, estimated_minutes, user_id_registration
      ) VALUES (
        '${SERVICE_KINDS.LAVADO_COCINA.prefix}-' || LPAD(nextval('home_service_code_seq')::text, 5, '0'), 'LAVADO_COCINA', 'APP', $1, 'PENDIENTE',
        $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12, $13,
        $14::date, $15, $16, $17, $18,
        $19, $20, $21, $22
      )
      RETURNING id
    `, [
      customer.id,
      kitchen.code, kitchen.label, kitchen.needs_detail ? kitchenOther : (kitchenOther || null),
      cleaning.code, cleaning.label,
      address, district, reference, latitude, longitude, useRegistered, contactPhone,
      payload.preferred_date, slot.code, slotLabel(slot), photoPath, notes,
      estimatedPrice, estimatedPrice === null, settings.durations.LAVADO_COCINA, userId
    ]);
    await addEvent(client, rows[0].id, {
      type: 'CREADO',
      to: 'PENDIENTE',
      message: estimatedPrice === null ? 'Solicitud registrada desde la App · pendiente de cotización' : `Solicitud registrada desde la App · precio estimado ${formatMoney(estimatedPrice)}`,
      userId,
      role: 'CLIENTE'
    });
    return rows[0].id;
  });
  return { request: await getForCustomer(userId, id), created: true };
};

/** El cliente acepta el precio cotizado → Confirmado */
const acceptPrice = async (userId, id) => {
  const customer = await requireCustomer(userId);
  await withTransaction(async (client) => {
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
  });
  return getForCustomer(userId, id);
};

const cancelByCustomer = async (userId, id, reasonIn) => {
  const customer = await requireCustomer(userId);
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 3) throw new HomeServiceError('Cuéntanos el motivo de la cancelación');
  let previous;
  let wasPublished = false;
  await withTransaction(async (client) => {
    const { rows: current } = await client.query(
      'SELECT status, amount_paid, worker_id, is_published, service_kind FROM home_service_requests WHERE id = $1 AND customer_id = $2 FOR UPDATE',
      [id, customer.id]
    );
    if (!current[0]) throw new HomeServiceError('Solicitud no encontrada', 404);
    previous = current[0].status;
    wasPublished = current[0].is_published;
    if (!CUSTOMER_CANCELLABLE.includes(previous) || current[0].worker_id) {
      throw new HomeServiceError('El servicio ya fue programado con un trabajador. Para cancelarlo comunícate con nosotros.', 409);
    }
    if (Number(current[0].amount_paid) > 0) throw new HomeServiceError('Esta solicitud tiene pagos registrados. Comunícate con nosotros para cancelarla.', 409);
    await client.query(`
      UPDATE home_service_requests
      SET status = 'CANCELADO', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3, is_published = false,
          user_id_modification = $2, date_time_modification = NOW()
      WHERE id = $1
    `, [id, userId, `Cancelado por el cliente: ${reason}`.slice(0, 300)]);
    await addEvent(client, id, { type: 'ESTADO', from: previous, to: 'CANCELADO', message: `Cancelado por el cliente: ${reason}`, userId, role: 'CLIENTE' });
  });
  return { request: await getForCustomer(userId, id), previousStatus: previous, wasPublished };
};

// ------------------------------------------------------------
// Gerencia / Base
// ------------------------------------------------------------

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
    SET agreed_price = $2, status = $3::varchar, requires_quote = false,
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
  return { previousStatus: current.status, status: nextStatus, price, priceChanged: previousPrice !== price, origin: current.origin };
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
    SET status = 'CONFIRMADO', agreed_price = $2, requires_quote = false, confirmed_at = NOW(), confirmed_by = $3,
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

/** Lee y valida fecha, hora/horario y duración de una programación */
const parseScheduleInput = (payload, settings, kind, current = null) => {
  if (!isValidDate(payload.scheduled_date)) throw new HomeServiceError('Selecciona la fecha de atención');
  const today = limaToday();
  if (payload.scheduled_date < today) throw new HomeServiceError('La fecha de atención no puede ser anterior a hoy');

  let time = null;
  if (payload.scheduled_time) {
    if (!isValidTime(String(payload.scheduled_time).slice(0, 5))) throw new HomeServiceError('La hora no es válida');
    time = String(payload.scheduled_time).slice(0, 5);
    if (payload.scheduled_date === today && timeToMinutes(time) < limaNowMinutes() - 30) {
      throw new HomeServiceError('Esa hora de hoy ya pasó: elige una hora posterior');
    }
  }

  let slot = null;
  if (payload.scheduled_slot) {
    slot = settings.time_slots.find((s) => s.code === payload.scheduled_slot) || null;
    if (!slot) throw new HomeServiceError('Selecciona un horario válido');
  } else if (time) {
    slot = slotForTime(settings, time);
  }
  if (!slot && !time) throw new HomeServiceError('Indica la hora o el horario de atención');

  const minutesIn = payload.estimated_minutes === undefined || payload.estimated_minutes === null || payload.estimated_minutes === ''
    ? (current?.estimated_minutes || settings.durations[kind])
    : Number(payload.estimated_minutes);
  if (!Number.isInteger(minutesIn) || minutesIn < 15 || minutesIn > 720) throw new HomeServiceError('La duración estimada debe estar entre 15 y 720 minutos');

  return {
    date: payload.scheduled_date,
    time,
    slot,
    slotLabelText: slot ? slotLabel(slot) : (time ? `Hora ${formatMinutes(timeToMinutes(time))}` : null),
    minutes: minutesIn
  };
};

const whenText = (date, slot, time) => `${formatDateEs(date)}${slot ? ` · ${slot.label}` : ''}${time ? ` ${formatMinutes(timeToMinutes(time))}` : ''}`;

/** Bloquea la agenda del repartidor mientras se le asigna o acepta un servicio */
const lockWorkerAgenda = (client, workerId) => client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [ACCEPT_LOCK_NAMESPACE, workerId]);

/**
 * GENERAR SERVICIO (Gerencia / Base): cliente existente (búsqueda universal), tipo de servicio,
 * descripción, fecha y hora, zona, y despacho: publicarlo para que un repartidor habilitado lo
 * tome, asignarlo directamente o dejarlo por asignar.
 */
const createByStaff = async (user, payload) => {
  const kind = String(payload.service_kind || '').toUpperCase();
  if (!SERVICE_KINDS[kind]) throw new HomeServiceError('Elige el tipo de servicio');
  const customerId = toInt(payload.customer_id);
  if (!customerId) throw new HomeServiceError('Busca y selecciona al cliente');
  const settings = await getSettings();

  const { rows: customerRows } = await pool.query(`
    SELECT c.id, c.address, c.district, c.reference, c.latitude, c.longitude, u.full_name, u.phone
    FROM customers c JOIN users u ON u.id = c.user_id
    WHERE c.id = $1 AND c.status = 'active'
  `, [customerId]);
  const customer = customerRows[0];
  if (!customer) throw new HomeServiceError('El cliente no existe o está inactivo', 404);

  // Qué se va a hacer
  let kitchen = null;
  let kitchenOther = cleanText(payload.kitchen_type_other, 120) || null;
  let cleaning = null;
  let workType = null;
  let estimatedPrice = null;
  if (payload.kitchen_type) {
    kitchen = settings.kitchen_types.find((k) => k.code === payload.kitchen_type) || null;
    if (!kitchen) throw new HomeServiceError('Selecciona un tipo de cocina válido');
  }
  if (kind === 'LAVADO_COCINA') {
    if (!kitchen) throw new HomeServiceError('Selecciona el tipo de cocina');
    if (kitchen.needs_detail && (!kitchenOther || kitchenOther.length < 3)) throw new HomeServiceError('Describe el tipo de cocina');
    cleaning = settings.cleaning_types.find((c) => c.code === payload.cleaning_type) || null;
    if (!cleaning) throw new HomeServiceError('Selecciona el tipo de limpieza');
    estimatedPrice = lookupRate(settings, kitchen.code, cleaning.code);
  } else {
    workType = settings.maintenance_types.find((t) => t.code === payload.work_type) || null;
    if (!workType) throw new HomeServiceError('Selecciona el tipo de trabajo');
    estimatedPrice = workType.price === null || workType.price === undefined || workType.price === '' ? null : round2(workType.price);
  }
  if (!kitchen) kitchenOther = null;
  const description = cleanMultiline(payload.work_description, 1500);
  if (kind === 'MANTENIMIENTO_REPARACION' && description.length < 5) throw new HomeServiceError('Describe el trabajo a realizar (falla, repuesto, etc.)');

  // Cuándo y dónde
  if (!payload.scheduled_time) throw new HomeServiceError('Indica la hora de atención');
  const schedule = parseScheduleInput(payload, settings, kind);
  const zone = cleanText(payload.service_zone, 80);
  if (zone.length < 2) throw new HomeServiceError('Indica la zona de atención');

  const useRegistered = !(payload.use_registered_address === false || payload.use_registered_address === 'false');
  let address;
  let district;
  let reference;
  let latitude = null;
  let longitude = null;
  if (useRegistered) {
    address = cleanText(customer.address, 300);
    if (!address) throw new HomeServiceError('El cliente no tiene dirección registrada: escribe la dirección del servicio');
    district = cleanText(customer.district, 100) || null;
    reference = cleanText(customer.reference, 300) || null;
    latitude = customer.latitude;
    longitude = customer.longitude;
  } else {
    address = cleanText(payload.address, 300);
    if (address.length < 5) throw new HomeServiceError('Escribe la dirección del servicio');
    district = cleanText(payload.district, 100) || null;
    reference = cleanText(payload.reference, 300) || null;
  }
  const contactPhone = cleanText(payload.contact_phone, 20).replace(/[^\d+ ]/g, '') || customer.phone || null;
  const agreedPrice = parseMoney(payload.agreed_price, 'el precio del servicio');
  const notes = cleanMultiline(payload.notes, 1000) || null;
  const staffNotes = cleanMultiline(payload.staff_notes, 1500) || null;

  const dispatch = ['PUBLICAR', 'ASIGNAR', 'GUARDAR'].includes(payload.dispatch) ? payload.dispatch : 'PUBLICAR';
  const workerId = dispatch === 'ASIGNAR' ? toInt(payload.worker_id) : null;
  if (dispatch === 'ASIGNAR' && !workerId) throw new HomeServiceError('Selecciona el repartidor que atenderá el servicio');

  // Doble clic: el mismo servicio generado hace menos de 2 minutos es el mismo
  const { rows: duplicates } = await pool.query(`
    SELECT id FROM home_service_requests
    WHERE customer_id = $1 AND service_kind = $2 AND origin = 'OFICINA'
      AND scheduled_date = $3::date AND scheduled_time = $4::time
      AND status NOT IN ('FINALIZADO', 'CANCELADO')
      AND date_time_registration > NOW() - INTERVAL '2 minutes'
    ORDER BY id DESC LIMIT 1
  `, [customer.id, kind, schedule.date, schedule.time]);
  if (duplicates[0]) return { id: duplicates[0].id, created: false, dispatch, workerId: null };

  return withTransaction(async (client) => {
    let worker = null;
    let forced = [];
    if (workerId) {
      await lockWorkerAgenda(client, workerId);
      worker = await availability.requireWorker(client, workerId, kind);
      const result = await availability.assertNoConflicts(client, {
        workerId,
        workerName: worker.full_name,
        request: { id: null, service_kind: kind, scheduled_date: schedule.date, scheduled_time: schedule.time, estimated_minutes: schedule.minutes },
        settings,
        force: payload.force === true
      });
      forced = result.hard || [];
    }
    const publish = dispatch === 'PUBLICAR';
    const status = worker ? 'ASIGNADO' : 'CONFIRMADO';
    const finalPrice = agreedPrice ?? estimatedPrice;
    const codePrefix = SERVICE_KINDS[kind].prefix; // constante MR / LC

    const { rows } = await client.query(`
      INSERT INTO home_service_requests (
        code, service_kind, origin, customer_id, status,
        kitchen_type, kitchen_type_label, kitchen_type_other, cleaning_type, cleaning_type_label,
        work_type, work_type_label, work_description,
        address, district, reference, latitude, longitude, uses_registered_address, contact_phone,
        preferred_date, preferred_slot, preferred_slot_label, notes, staff_notes,
        estimated_price, requires_quote, agreed_price,
        scheduled_date, scheduled_slot, scheduled_slot_label, scheduled_time, estimated_minutes, service_zone,
        worker_id, assigned_by, assigned_at, accepted_via,
        confirmed_at, confirmed_by,
        is_published, published_at, published_by,
        user_id_registration
      ) VALUES (
        '${codePrefix}-' || LPAD(nextval('home_service_code_seq')::text, 5, '0'), $1, 'OFICINA', $2, $3,
        $4, $5, $6, $7, $8,
        $9, $10, $11,
        $12, $13, $14, $15, $16, $17, $18,
        $19::date, $20, $21, $22, $23,
        $24, $25, $26,
        $19::date, $20, $21, $27::time, $28, $29,
        $30::int, CASE WHEN $30::int IS NULL THEN NULL ELSE $31::int END, CASE WHEN $30::int IS NULL THEN NULL ELSE NOW() END,
        CASE WHEN $30::int IS NULL THEN NULL ELSE 'OFICINA' END,
        NOW(), $31,
        $32, CASE WHEN $32 THEN NOW() ELSE NULL END, CASE WHEN $32 THEN $31::int ELSE NULL END,
        $31
      )
      RETURNING id, code
    `, [
      kind, customer.id, status,
      kitchen?.code || null, kitchen?.label || null, kitchenOther, cleaning?.code || null, cleaning?.label || null,
      workType?.code || null, workType?.label || null, description || null,
      address, district, reference, latitude, longitude, useRegistered, contactPhone,
      schedule.date, schedule.slot?.code || null, schedule.slotLabelText, notes, staffNotes,
      estimatedPrice, finalPrice === null, agreedPrice,
      schedule.time, schedule.minutes, zone,
      worker?.id || null, user.id,
      publish
    ]);
    const { id, code } = rows[0];
    const when = whenText(schedule.date, schedule.slot, schedule.time);
    await addEvent(client, id, {
      type: 'CREADO',
      to: status,
      message: `Servicio generado por ${user.role === 'GERENTE' ? 'Gerencia' : 'Base'} para el ${when} · zona ${zone}${finalPrice === null ? ' · precio por cotizar' : ` · ${formatMoney(finalPrice)}`}`,
      userId: user.id,
      role: user.role
    });
    if (worker) {
      await addEvent(client, id, {
        type: 'ASIGNACION', from: 'CONFIRMADO', to: 'ASIGNADO',
        message: `Asignado a ${worker.full_name}${forced.length ? ` (se asignó pese al cruce con ${forced.map((c) => c.label).join(', ')})` : ''}`,
        userId: user.id, role: user.role
      });
    } else if (publish) {
      await addEvent(client, id, { type: 'PUBLICADO', message: 'Publicado para que un repartidor habilitado lo acepte', userId: user.id, role: user.role });
    }
    return { id, code, created: true, dispatch, workerId: worker?.id || null, published: publish, kind };
  });
};

/**
 * Programar fecha/hora y asignar (o reasignar / quitar) al repartidor, o publicar el servicio
 * para que uno habilitado lo acepte. Valida habilitación y cruces de horario
 * (force = asignar de todos modos, solo Gerencia/Base).
 */
const scheduleRequest = async (id, user, payload) => withTransaction(async (client) => {
  // Mismo orden de bloqueo que acceptService (agenda del repartidor → fila) para no interbloquearse
  const workerId = toInt(payload.worker_id);
  if (workerId) await lockWorkerAgenda(client, workerId);
  const current = await lockRequest(client, id);
  if (!['CONFIRMADO', 'ASIGNADO'].includes(current.status)) {
    throw new HomeServiceError(current.status === 'PENDIENTE' || current.status === 'EN_EVALUACION'
      ? 'Primero confirma el servicio con el cliente'
      : 'El servicio ya está en atención y no se puede reprogramar', 409);
  }
  const settings = await getSettings(client);
  const schedule = parseScheduleInput(payload, settings, current.service_kind, current);
  const zone = payload.service_zone === undefined ? current.service_zone : (cleanText(payload.service_zone, 80) || null);

  const previousWorkerId = current.worker_id;
  const workerChanged = (previousWorkerId || null) !== (workerId || null);
  let worker = null;
  let forced = [];
  if (workerId) {
    // A un repartidor nuevo se le exige la habilitación; reprogramar al mismo no la vuelve a pedir
    worker = await availability.requireWorker(client, workerId, workerChanged ? current.service_kind : null);
    const result = await availability.assertNoConflicts(client, {
      workerId,
      workerName: worker.full_name,
      request: { ...current, scheduled_date: schedule.date, scheduled_time: schedule.time, scheduled_slot: schedule.slot?.code || null, estimated_minutes: schedule.minutes },
      settings,
      force: payload.force === true
    });
    forced = result.hard || [];
  }
  const publish = !worker && payload.publish === true;
  const nextStatus = worker ? 'ASIGNADO' : 'CONFIRMADO';

  await client.query(`
    UPDATE home_service_requests
    SET scheduled_date = $2::date, scheduled_slot = $3, scheduled_slot_label = $4, scheduled_time = $5::time,
        estimated_minutes = $6, service_zone = $7,
        worker_id = $8::int, status = $9::varchar,
        assigned_by = CASE WHEN $10::boolean THEN (CASE WHEN $8::int IS NULL THEN NULL ELSE $11::int END) ELSE assigned_by END,
        assigned_at = CASE WHEN $10::boolean THEN (CASE WHEN $8::int IS NULL THEN NULL ELSE NOW() END) ELSE assigned_at END,
        accepted_via = CASE WHEN $10::boolean THEN (CASE WHEN $8::int IS NULL THEN NULL ELSE 'OFICINA' END) ELSE accepted_via END,
        attention_confirmed_at = CASE WHEN $10::boolean THEN NULL ELSE attention_confirmed_at END,
        is_published = $12::boolean,
        published_at = CASE WHEN $12::boolean THEN COALESCE(CASE WHEN is_published THEN published_at END, NOW()) ELSE NULL END,
        published_by = CASE WHEN $12::boolean THEN COALESCE(CASE WHEN is_published THEN published_by END, $11::int) ELSE NULL END,
        user_id_modification = $11::int, date_time_modification = NOW()
    WHERE id = $1
  `, [id, schedule.date, schedule.slot?.code || null, schedule.slotLabelText, schedule.time, schedule.minutes, zone,
    worker?.id || null, nextStatus, workerChanged, user.id, publish]);

  let message = `Programado para el ${whenText(schedule.date, schedule.slot, schedule.time)}`;
  if (workerChanged) message += worker ? ` · asignado a ${worker.full_name}` : ' · sin repartidor asignado';
  if (forced.length) message += ` (se asignó pese al cruce con ${forced.map((c) => c.label).join(', ')})`;
  if (publish && !current.is_published) message += ' · publicado para que un repartidor habilitado lo acepte';
  if (!publish && current.is_published && !worker) message += ' · retirado de los disponibles';
  await addEvent(client, id, {
    type: workerChanged ? 'ASIGNACION' : (publish && !current.is_published ? 'PUBLICADO' : 'PROGRAMACION'),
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
    published: publish,
    publishedNow: publish && !current.is_published,
    unpublished: !publish && current.is_published,
    kind: current.service_kind,
    scheduleChanged: current.scheduled_date === null
      || String(current.scheduled_slot || '') !== String(schedule.slot?.code || '')
      || (current.scheduled_time ? String(current.scheduled_time).slice(0, 5) : null) !== schedule.time
      || toDateString(current.scheduled_date) !== schedule.date
  };
});

/** Datos operativos del servicio: descripción, observaciones para el repartidor, zona y celular */
const updateDetails = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, id);
  if (FINAL_STATUSES.includes(current.status)) throw new HomeServiceError('El servicio ya está finalizado o cancelado', 409);
  const next = {
    work_description: payload.work_description === undefined ? current.work_description : (cleanMultiline(payload.work_description, 1500) || null),
    notes: payload.notes === undefined ? current.notes : (cleanMultiline(payload.notes, 1000) || null),
    service_zone: payload.service_zone === undefined ? current.service_zone : (cleanText(payload.service_zone, 80) || null),
    contact_phone: payload.contact_phone === undefined ? current.contact_phone : (cleanText(payload.contact_phone, 20).replace(/[^\d+ ]/g, '') || null)
  };
  if (current.service_kind === 'MANTENIMIENTO_REPARACION' && (!next.work_description || next.work_description.length < 5)) {
    throw new HomeServiceError('Describe el trabajo a realizar');
  }
  await client.query(`
    UPDATE home_service_requests
    SET work_description = $2, notes = $3, service_zone = $4, contact_phone = $5,
        user_id_modification = $6, date_time_modification = NOW()
    WHERE id = $1
  `, [id, next.work_description, next.notes, next.service_zone, next.contact_phone, user.id]);
  await addEvent(client, id, { type: 'DATOS', message: 'Datos del servicio actualizados (descripción, observaciones, zona o celular)', userId: user.id, role: user.role });
  return { workerId: current.worker_id };
});

/** Cancelar (Gerencia / Base) indicando el motivo */
const cancelByStaff = async (id, user, reasonIn) => withTransaction(async (client) => {
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 3) throw new HomeServiceError('Indica el motivo de la cancelación');
  const current = await lockRequest(client, id);
  if (FINAL_STATUSES.includes(current.status)) throw new HomeServiceError('La solicitud ya está finalizada o cancelada', 409);
  if (Number(current.amount_paid) > 0) throw new HomeServiceError('La solicitud tiene pagos registrados: Gerencia debe anularlos antes de cancelar', 409);
  await client.query(`
    UPDATE home_service_requests
    SET status = 'CANCELADO', cancelled_at = NOW(), cancelled_by = $2, cancel_reason = $3, is_published = false,
        user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id, reason]);
  await addEvent(client, id, { type: 'ESTADO', from: current.status, to: 'CANCELADO', message: `Cancelado: ${reason}`, userId: user.id, role: user.role });
  return { previousStatus: current.status, workerId: current.worker_id, reason, wasPublished: current.is_published, kind: current.service_kind };
});

/** Notas internas de coordinación (no las ve el cliente ni el repartidor) */
const updateStaffNotes = async (id, user, notesIn) => {
  const notes = cleanMultiline(notesIn, 1500) || null;
  const { rowCount } = await pool.query(`
    UPDATE home_service_requests SET staff_notes = $2, user_id_modification = $3, date_time_modification = NOW()
    WHERE id = $1
  `, [id, notes, user.id]);
  if (!rowCount) throw new HomeServiceError('Solicitud no encontrada', 404);
};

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
 * Con cash_register_user_id entra a la caja abierta de ese usuario; sin él queda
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
// Repartidor (App)
// ------------------------------------------------------------

/** El repartidor no ve notas internas, otros costos de Gerencia ni la utilidad */
const WORKER_FIELDS = (row) => ({
  ...row,
  staff_notes: undefined,
  other_costs: undefined,
  other_costs_note: undefined,
  total_cost: undefined,
  profit: undefined,
  margin: undefined
});

/** Vista previa de un servicio disponible: cliente y zona, sin celular ni dirección exacta */
const AVAILABLE_FIELDS = (row, conflict) => ({
  id: row.id,
  code: row.code,
  service_kind: row.service_kind,
  kind_label: row.kind_label,
  work_label: row.work_label,
  status: row.status,
  is_available: row.is_available,
  is_preview: true,
  kitchen_type_label: row.kitchen_type_label,
  kitchen_type_other: row.kitchen_type_other,
  cleaning_type_label: row.cleaning_type_label,
  work_type_label: row.work_type_label,
  work_description: row.work_description,
  notes: row.notes,
  customer_name: row.customer_name,
  district: row.district,
  service_zone: row.service_zone,
  scheduled_date: row.scheduled_date,
  scheduled_time: row.scheduled_time,
  scheduled_slot_label: row.scheduled_slot_label,
  preferred_date: row.preferred_date,
  preferred_slot_label: row.preferred_slot_label,
  estimated_minutes: row.estimated_minutes,
  final_price: row.final_price,
  published_at: row.published_at,
  conflict
});

/** Situación de la agenda del repartidor para un servicio */
const conflictSummary = (windowObj, agendaItems, buffer) => {
  const { hard, soft } = availability.conflictsFor(windowObj, agendaItems, buffer);
  if (hard.length) return { status: 'OCUPADO', items: hard };
  if (soft.length) return { status: 'POSIBLE_CRUCE', items: soft };
  return { status: 'LIBRE', items: [] };
};

/** Servicios publicados que el repartidor puede aceptar (según su habilitación) */
const listAvailableForWorker = async (workerId) => {
  const skills = await availability.getWorkerSkills(workerId);
  const kinds = KIND_CODES.filter((k) => availability.isEnabledFor(skills, k));
  if (!kinds.length) return { data: [], enabled_kinds: [] };
  const today = limaToday();
  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    WHERE r.status = 'CONFIRMADO' AND r.worker_id IS NULL AND r.is_published
      AND r.service_kind = ANY($1::varchar[])
      AND COALESCE(r.scheduled_date, r.preferred_date) >= $2::date
    ORDER BY COALESCE(r.scheduled_date, r.preferred_date) ASC, r.scheduled_time ASC NULLS LAST, r.id ASC
    LIMIT 100
  `, [kinds, today]);
  const settings = await getSettings();
  const data = rows.map(decorate);
  const dates = [...new Set(data.map((r) => r.scheduled_date || r.preferred_date).filter(Boolean))];
  const agendas = new Map();
  for (const date of dates) {
    const agenda = await availability.getAgenda(pool, [workerId], date, settings);
    agendas.set(date, agenda.get(workerId) || []);
  }
  return {
    enabled_kinds: kinds,
    data: data.map((row) => {
      const w = availability.serviceWindow(row, settings);
      const conflict = conflictSummary(w, agendas.get(w?.date) || [], settings.travel_buffer_minutes);
      return AVAILABLE_FIELDS(row, conflict);
    })
  };
};

const listForWorker = async (workerId, scope = 'active') => {
  if (scope === 'available') return listAvailableForWorker(workerId);
  const isHistory = scope === 'history';
  const { rows } = await pool.query(`
    ${REQUEST_SELECT}
    WHERE r.worker_id = $1
      AND ${isHistory ? `r.status IN ('FINALIZADO', 'CANCELADO')` : 'r.status = ANY($2::varchar[])'}
    ORDER BY ${isHistory
      ? 'COALESCE(r.finished_at, r.cancelled_at, r.date_time_registration) DESC'
      : `CASE r.status WHEN 'EN_PROCESO' THEN 0 WHEN 'EN_DOMICILIO' THEN 1 WHEN 'EN_CAMINO' THEN 2 ELSE 3 END, r.scheduled_date ASC NULLS LAST, r.scheduled_time ASC NULLS LAST, r.id ASC`}
    LIMIT ${isHistory ? 60 : 100}
  `, isHistory ? [workerId] : [workerId, WORKER_BUSY_STATUSES]);
  return { data: rows.map((row) => WORKER_FIELDS(decorate(row))) };
};

/** Resumen para el panel y el menú del repartidor */
const workerCounters = async (workerId) => {
  const [available, mine] = await Promise.all([
    listAvailableForWorker(workerId),
    pool.query('SELECT COUNT(*)::int AS n FROM home_service_requests WHERE worker_id = $1 AND status = ANY($2::varchar[])', [workerId, WORKER_BUSY_STATUSES])
  ]);
  return {
    available: available.data.filter((r) => r.conflict?.status !== 'OCUPADO').length,
    available_total: available.data.length,
    mine: mine.rows[0].n,
    enabled_kinds: available.enabled_kinds
  };
};

const getForWorker = async (workerId, id) => {
  const row = await getRequestRow(id);
  if (!row) throw new HomeServiceError('Servicio no encontrado', 404);
  if (row.worker_id === workerId) {
    const [payments, items, skills, settings] = await Promise.all([
      getPayments(id),
      costs.listItems(id),
      availability.getWorkerSkills(workerId),
      getSettings()
    ]);
    const rate = settings.labor_rates[row.service_kind] || {};
    return {
      ...WORKER_FIELDS(row),
      payments: payments.filter((p) => p.status === 'active'),
      items: items.filter((i) => i.status === 'active'),
      can_collect: skills.can_collect,
      can_return: WORKER_RETURNABLE.includes(row.status),
      labor_mode: rate.mode || 'FIJO',
      requires_inventory_approval: settings.approval_rules[row.service_kind]?.inventory === true,
      suggested_hours: costs.elapsedHours(row.started_at),
      items_warehouse: settings.items_warehouse
    };
  }
  if (row.is_available) {
    const skills = await availability.getWorkerSkills(workerId);
    if (!availability.isEnabledFor(skills, row.service_kind)) throw new HomeServiceError(`No estás habilitado para ${kindNoun(row.service_kind)}`, 403);
    const settings = await getSettings();
    const w = availability.serviceWindow(row, settings);
    const agenda = await availability.getAgenda(pool, [workerId], w?.date, settings);
    return AVAILABLE_FIELDS(row, conflictSummary(w, agenda.get(workerId) || [], settings.travel_buffer_minutes));
  }
  throw new HomeServiceError(row.worker_id ? 'Este servicio ya fue tomado por otro repartidor' : 'Este servicio ya no está disponible', 404, 'NOT_AVAILABLE');
};

const lockWorkerRequest = async (client, id, workerId) => {
  const current = await lockRequest(client, id);
  if (current.worker_id !== workerId) throw new HomeServiceError('Este servicio ya no está asignado a ti', 403);
  return current;
};

/**
 * Aceptar un servicio publicado. Solo uno lo obtiene aunque varios acepten a la vez:
 * fila bloqueada + UPDATE condicionado a worker_id IS NULL.
 */
const acceptService = async (id, user) => withTransaction(async (client) => {
  await lockWorkerAgenda(client, user.id);
  const current = await lockRequest(client, id);
  if (current.worker_id === user.id && WORKER_BUSY_STATUSES.includes(current.status)) {
    return { alreadyMine: true, previousStatus: current.status, kind: current.service_kind };
  }
  if (current.worker_id) throw new HomeServiceError('Otro repartidor ya aceptó este servicio', 409, 'TAKEN');
  if (current.status !== 'CONFIRMADO' || !current.is_published) throw new HomeServiceError('Este servicio ya no está disponible', 409, 'NOT_AVAILABLE');

  let worker;
  try {
    worker = await availability.requireWorker(client, user.id, current.service_kind);
  } catch (error) {
    if (error.code === 'WORKER_NOT_ENABLED') throw new HomeServiceError(`No estás habilitado para ${kindNoun(current.service_kind)}. Consulta con Gerencia.`, 403, 'WORKER_NOT_ENABLED');
    throw error;
  }
  const serviceDate = toDateString(current.scheduled_date) || toDateString(current.preferred_date);
  if (serviceDate && serviceDate < limaToday()) throw new HomeServiceError('La fecha de este servicio ya pasó. Comunícate con la oficina.', 409);

  const settings = await getSettings(client);
  await availability.assertNoConflicts(client, { workerId: user.id, request: current, settings });

  const { rowCount } = await client.query(`
    UPDATE home_service_requests
    SET worker_id = $2, status = 'ASIGNADO', assigned_by = $2, assigned_at = NOW(), accepted_via = 'APP',
        is_published = false, attention_confirmed_at = NULL,
        user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1 AND worker_id IS NULL AND status = 'CONFIRMADO'
  `, [id, user.id]);
  if (!rowCount) throw new HomeServiceError('Otro repartidor ya aceptó este servicio', 409, 'TAKEN');
  await addEvent(client, id, {
    type: 'ASIGNACION', from: 'CONFIRMADO', to: 'ASIGNADO',
    message: `Aceptado por ${worker.full_name} desde la App`,
    userId: user.id, role: user.role
  });
  return { previousStatus: 'CONFIRMADO', workerId: user.id, workerName: worker.full_name, kind: current.service_kind };
});

/** Devolver el servicio (no puede atenderlo) indicando el motivo: vuelve a la oficina para reasignarlo */
const returnService = async (id, user, reasonIn) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (!WORKER_RETURNABLE.includes(current.status)) {
    throw new HomeServiceError('Ya iniciaste el servicio: si no puedes terminarlo, comunícate con la oficina.', 409);
  }
  const reason = cleanText(reasonIn, 300);
  if (reason.length < 5) throw new HomeServiceError('Cuéntanos el motivo para devolver el servicio');
  await client.query(`
    UPDATE home_service_requests
    SET worker_id = NULL, status = 'CONFIRMADO', is_published = false, published_at = NULL, published_by = NULL,
        assigned_by = NULL, assigned_at = NULL, accepted_via = NULL,
        attention_confirmed_at = NULL, on_the_way_at = NULL, arrived_at = NULL,
        return_count = return_count + 1, last_return_reason = $2, last_returned_at = NOW(), last_returned_by = $3,
        user_id_modification = $3, date_time_modification = NOW()
    WHERE id = $1
  `, [id, reason, user.id]);
  await addEvent(client, id, {
    type: 'DEVUELTO', from: current.status, to: 'CONFIRMADO',
    message: `Devuelto por el repartidor: ${reason}`,
    userId: user.id, role: user.role
  });
  const { rows: nameRows } = await client.query('SELECT full_name FROM users WHERE id = $1', [user.id]);
  return { previousStatus: current.status, workerId: user.id, workerName: nameRows[0]?.full_name || null, reason, kind: current.service_kind };
});

/** Confirmar atención: el repartidor avisa que atenderá el servicio en la fecha programada */
const confirmAttention = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'ASIGNADO') throw new HomeServiceError('El servicio no está en estado Asignado', 409);
  if (current.attention_confirmed_at) return { already: true };
  await client.query(`
    UPDATE home_service_requests SET attention_confirmed_at = NOW(), user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ATENCION', message: 'El repartidor confirmó que atenderá el servicio', userId: user.id, role: user.role });
  return { previousStatus: 'ASIGNADO' };
});

const markOnTheWay = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'ASIGNADO') throw new HomeServiceError('El servicio no está en estado Asignado', 409);
  await client.query(`
    UPDATE home_service_requests
    SET status = 'EN_CAMINO', on_the_way_at = NOW(), attention_confirmed_at = COALESCE(attention_confirmed_at, NOW()),
        user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ESTADO', from: 'ASIGNADO', to: 'EN_CAMINO', message: 'El repartidor va en camino', userId: user.id, role: user.role });
  return { previousStatus: 'ASIGNADO' };
});

/** Llegué al domicilio */
const markArrived = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (!['ASIGNADO', 'EN_CAMINO'].includes(current.status)) throw new HomeServiceError('El servicio no está en camino', 409);
  await client.query(`
    UPDATE home_service_requests
    SET status = 'EN_DOMICILIO', arrived_at = NOW(), attention_confirmed_at = COALESCE(attention_confirmed_at, NOW()),
        user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1
  `, [id, user.id]);
  await addEvent(client, id, { type: 'ESTADO', from: current.status, to: 'EN_DOMICILIO', message: 'El repartidor llegó al domicilio', userId: user.id, role: user.role });
  return { previousStatus: current.status };
});

const startService = async (id, user) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (!['ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO'].includes(current.status)) throw new HomeServiceError('El servicio no se puede iniciar en su estado actual', 409);
  await client.query(`
    UPDATE home_service_requests
    SET status = 'EN_PROCESO', started_at = NOW(), arrived_at = COALESCE(arrived_at, NOW()),
        attention_confirmed_at = COALESCE(attention_confirmed_at, NOW()),
        user_id_modification = $2, date_time_modification = NOW()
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
  if (!WORKER_PHOTO_STATUSES.includes(pre.status)) throw new HomeServiceError('Las fotos se registran en el domicilio o con el servicio iniciado', 409);
  if ((pre[column] || []).length >= MAX_PHOTOS_PER_SLOT) throw new HomeServiceError(`Máximo ${MAX_PHOTOS_PER_SLOT} fotos del ${slot === 'ANTES' ? 'antes' : 'después'}`, 409);

  const url = await uploadImage(`home_services/request_${id}/${slot.toLowerCase()}`, file);
  return withTransaction(async (client) => {
    const current = await lockWorkerRequest(client, id, user.id);
    if (!WORKER_PHOTO_STATUSES.includes(current.status)) throw new HomeServiceError('Las fotos se registran en el domicilio o con el servicio iniciado', 409);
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
  if (!WORKER_PHOTO_STATUSES.includes(current.status)) throw new HomeServiceError('Solo se pueden quitar fotos con el servicio en atención', 409);
  const list = Array.isArray(current[column]) ? current[column] : [];
  const next = list.filter((photo) => photo.url !== url);
  await client.query(`UPDATE home_service_requests SET ${column} = $2::jsonb, date_time_modification = NOW() WHERE id = $1`, [id, JSON.stringify(next)]);
  return { slot, photos: next };
});

/**
 * Finalizar: trabajo realizado, observaciones, ayudante y horas (mano de obra según tarifas)
 * y el pago recibido (entra a la caja abierta del repartidor si está autorizado a cobrar).
 */
const finishService = async (id, user, payload) => withTransaction(async (client) => {
  const current = await lockWorkerRequest(client, id, user.id);
  if (current.status !== 'EN_PROCESO') throw new HomeServiceError('Primero marca «Servicio iniciado»', 409);
  if (!Array.isArray(current.after_photos) || current.after_photos.length === 0) {
    throw new HomeServiceError('Agrega al menos una foto de cómo quedó la cocina (después)');
  }
  const { rows: pendingRows } = await client.query(
    "SELECT COUNT(*)::int AS n FROM home_service_items WHERE request_id = $1 AND status = 'active' AND approval_status = 'PENDIENTE'",
    [id]
  );
  if (pendingRows[0].n > 0) {
    throw new HomeServiceError('Tienes productos esperando la aprobación de la oficina. Espera la respuesta o quítalos para finalizar.', 409, 'PENDING_APPROVALS');
  }
  const workDone = cleanMultiline(payload.work_done, 1500) || null;
  if (current.service_kind === 'MANTENIMIENTO_REPARACION' && (!workDone || workDone.length < 5)) {
    throw new HomeServiceError('Describe el trabajo realizado');
  }
  const workerNotes = cleanMultiline(payload.worker_notes, 1500) || null;

  // Compatibilidad con la versión anterior de la App (materiales en texto libre)
  if (Array.isArray(payload.materials)) {
    for (const material of payload.materials.slice(0, 30)) {
      const name = cleanText(material?.name, 120);
      if (!name) continue;
      const total = parseMoney(material?.cost, `el costo de "${name}"`) ?? 0;
      await client.query(`
        INSERT INTO home_service_items (request_id, source, name, quantity, unit_cost, total_cost, approval_status, request_note, registered_role, user_id_registration)
        VALUES ($1, 'EXTERNO', $2, 1, $3, $3, 'APROBADO', $4, $5, $6)
      `, [id, name, total, material?.quantity ? `Cantidad: ${cleanText(material.quantity, 60)}` : null, user.role, user.id]);
    }
  }

  const settings = await getSettings(client);
  await costs.applyLaborOnFinish(client, current, settings, payload);

  let payment = null;
  const paymentIn = payload.payment || {};
  if (paymentIn.received === true) {
    const skills = await availability.getWorkerSkills(user.id, client);
    if (!skills.can_collect) {
      throw new HomeServiceError('No tienes autorización para registrar cobros de servicios. Marca «No cobré» y la oficina registrará el pago.', 403, 'CANNOT_COLLECT');
    }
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
    SET status = 'FINALIZADO', finished_at = NOW(), work_done = $2, worker_notes = $3,
        user_id_modification = $4, date_time_modification = NOW()
    WHERE id = $1
  `, [id, workDone, workerNotes, user.id]);
  await costs.recalcCosts(client, id);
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
  const group = REPORT_GROUPS.includes(query.group) ? query.group : 'day';
  const kind = KIND_CODES.includes(query.service_kind) ? query.service_kind : null;
  const workerId = toInt(query.worker_id);
  const zone = cleanText(query.zone, 80) || null;

  const params = [dateFrom, dateTo];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  let scope = '';
  if (kind) scope += ` AND r.service_kind = ${add(kind)}`;
  if (workerId) scope += ` AND r.worker_id = ${add(workerId)}`;
  if (zone) scope += ` AND COALESCE(r.service_zone, r.district, '') ILIKE ${add(`%${zone}%`)}`;

  const finishedWhere = `r.status = 'FINALIZADO' AND (r.finished_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date ${scope}`;
  const priceExpr = 'COALESCE(r.agreed_price, r.estimated_price, 0)';
  const costExpr = '(r.materials_cost + r.labor_cost + r.other_costs)';
  const sums = `
    COUNT(*)::int AS count,
    COALESCE(SUM(${priceExpr}), 0) AS billed,
    COALESCE(SUM(r.materials_cost), 0) AS items,
    COALESCE(SUM(r.labor_cost), 0) AS labor,
    COALESCE(SUM(r.other_costs), 0) AS other_costs,
    COALESCE(SUM(${costExpr}), 0) AS costs
  `;

  const [requests, finished, collected, byKind, byWork, byWorker, byZone, series, pending, byMethod] = await Promise.all([
    pool.query(`
      SELECT r.status, COUNT(*)::int AS count
      FROM home_service_requests r
      WHERE (r.date_time_registration AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date ${scope}
      GROUP BY r.status
    `, params),
    pool.query(`SELECT ${sums} FROM home_service_requests r WHERE ${finishedWhere}`, params),
    pool.query(`
      SELECT COALESCE(SUM(p.amount), 0) AS collected, COUNT(*)::int AS payments
      FROM home_service_payments p
      JOIN home_service_requests r ON r.id = p.request_id
      WHERE p.status = 'active' AND (p.paid_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date ${scope}
    `, params),
    pool.query(`
      SELECT r.service_kind AS code, ${sums}
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY r.service_kind ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT r.service_kind AS kind,
             COALESCE(CASE WHEN r.service_kind = 'MANTENIMIENTO_REPARACION' THEN r.work_type ELSE r.cleaning_type END, 'OTRO') AS code,
             MAX(CASE WHEN r.service_kind = 'MANTENIMIENTO_REPARACION' THEN r.work_type_label ELSE r.cleaning_type_label END) AS label,
             ${sums}
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY 1, 2 ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT r.worker_id AS id, COALESCE(MAX(w.full_name), 'Sin repartidor') AS name, ${sums},
             COALESCE(SUM(r.amount_paid), 0) AS paid,
             COUNT(*) FILTER (WHERE r.service_kind = 'MANTENIMIENTO_REPARACION')::int AS maintenance_count,
             COUNT(*) FILTER (WHERE r.service_kind = 'LAVADO_COCINA')::int AS cleaning_count,
             COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (r.finished_at - r.started_at)) / 60) FILTER (WHERE r.started_at IS NOT NULL)), 0)::int AS avg_minutes
      FROM home_service_requests r LEFT JOIN users w ON w.id = r.worker_id
      WHERE ${finishedWhere}
      GROUP BY r.worker_id ORDER BY count DESC
    `, params),
    pool.query(`
      SELECT COALESCE(NULLIF(r.service_zone, ''), NULLIF(r.district, ''), 'Sin zona') AS label, ${sums}
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY 1 ORDER BY count DESC
      LIMIT 30
    `, params),
    pool.query(`
      SELECT to_char(date_trunc('${group}', (r.finished_at AT TIME ZONE 'America/Lima'))::date, 'YYYY-MM-DD') AS period, ${sums}
      FROM home_service_requests r WHERE ${finishedWhere}
      GROUP BY 1 ORDER BY 1
    `, params),
    pool.query(`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(${priceExpr} - r.amount_paid), 0) AS amount
      FROM home_service_requests r
      WHERE r.status = 'FINALIZADO' AND ${priceExpr} - r.amount_paid > 0.005 ${scope.replace(/\$(\d+)/g, (m, n) => `$${Number(n) - 2}`)}
    `, params.slice(2)),
    pool.query(`
      SELECT p.payment_method AS method, COALESCE(SUM(p.amount), 0) AS amount, COUNT(*)::int AS count
      FROM home_service_payments p
      JOIN home_service_requests r ON r.id = p.request_id
      WHERE p.status = 'active' AND (p.paid_at AT TIME ZONE 'America/Lima')::date BETWEEN $1::date AND $2::date ${scope}
      GROUP BY p.payment_method ORDER BY amount DESC
    `, params)
  ]);

  const statusCounts = Object.fromEntries(Object.keys(STATUS_LABELS).map((s) => [s, 0]));
  for (const row of requests.rows) statusCounts[row.status] = row.count;
  const money = (row) => {
    const out = { ...row };
    for (const k of ['billed', 'items', 'labor', 'other_costs', 'costs', 'paid', 'amount']) {
      if (out[k] !== undefined) out[k] = round2(out[k]);
    }
    if (out.billed !== undefined && out.costs !== undefined) {
      out.profit = round2(out.billed - out.costs);
      out.margin = out.billed > 0 ? round2((out.profit / out.billed) * 100) : null;
    }
    return out;
  };
  const f = money(finished.rows[0]);

  return {
    range: { date_from: dateFrom, date_to: dateTo, group },
    filters: { service_kind: kind, worker_id: workerId, zone },
    requests: {
      total: Object.values(statusCounts).reduce((a, b) => a + b, 0),
      by_status: statusCounts
    },
    finished: {
      ...f,
      materials: f.items,
      average_ticket: f.count ? round2(f.billed / f.count) : 0,
      average_profit: f.count ? round2(f.profit / f.count) : 0
    },
    collected: { amount: round2(collected.rows[0].collected), payments: collected.rows[0].payments },
    pending_collection: { count: pending.rows[0].count, amount: round2(pending.rows[0].amount) },
    by_kind: byKind.rows.map(money).map((r) => ({ ...r, label: kindLabel(r.code) })),
    by_work: byWork.rows.map(money).map((r) => ({ ...r, kind_label: kindLabel(r.kind), label: r.label || 'Sin tipo' })),
    by_worker: byWorker.rows.map(money),
    by_zone: byZone.rows.map(money),
    by_method: byMethod.rows.map(money),
    series: series.rows.map(money)
  };
};

module.exports = {
  HomeServiceError,
  STATUS_LABELS,
  PAYMENT_METHODS,
  // configuración
  getSettings,
  updateSettings,
  getZoneSuggestions,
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
  createByStaff,
  startEvaluation,
  setPrice,
  confirmRequest,
  scheduleRequest,
  updateDetails,
  cancelByStaff,
  updateStaffNotes,
  registerPayment,
  voidPayment,
  // repartidor
  listForWorker,
  workerCounters,
  getForWorker,
  acceptService,
  returnService,
  confirmAttention,
  markOnTheWay,
  markArrived,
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
