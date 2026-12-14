const crypto = require('crypto');
const pool = require('../config/db');
const inventoryService = require('../services/inventoryService');
const s3Service = require('../services/s3Service');
const {
  CHECKLIST_ITEM_TYPES, FIELD_MODES, PHOTO_SLOTS, SEVERITIES, RESULTS, TYPE_ICONS
} = require('./maintenanceTechSchema');
const { searchHaystackSql, customerSearchColumns, searchTerms } = require('../utils/textSearch');

/** Dónde busca el historial de servicios técnicos: cliente (igual que Clientes) + servicio */
const SERVICE_SEARCH_HAYSTACK_SQL = searchHaystackSql(
  customerSearchColumns('u', 'c'),
  'msv.service_number', 'msv.equipment_label', 'msv.problem_type'
);

/**
 * REGISTRO TÉCNICO DE MANTENIMIENTO
 * - Configuración (GERENTE): tipos de servicio con su checklist y reglas, catálogos del formulario.
 * - Formulario del repartidor: datos para llenarlo, fotos/firma y cierre transaccional del servicio.
 * - Gerencia/Base: historial por cliente y equipo, detalle completo, reportes y seguimientos.
 *
 * Repuestos: se cobran al cliente a PRECIO DE VENTA (products.sale_price) — es lo que ve el repartidor
 * y lo que suma subtotal/parts_cost/total_cost. El costo de compra (products.cost) se congela aparte en
 * maintenance_service_parts.unit_cost solo como referencia de margen. El stock lo mueve
 * inventoryService.updateStock (SALIDA).
 */

const LIMA_TZ = 'America/Lima';
const DONE_DATE_SQL = `(msv.completion_datetime AT TIME ZONE '${LIMA_TZ}')::date`;
const PHOTO_LABELS = { ANTES: 'Antes', PROBLEMA: 'Problema', DESPUES: 'Después' };
const UPLOAD_SLOTS = [...PHOTO_SLOTS, 'FIRMA'];
const MAX_CHECKLIST_ITEMS = 25;
const MAX_PARTS = 30;

class MaintenanceError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

// ============================================================
// Utilidades
// ============================================================

const cleanText = (value, max) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const cleanMultiline = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const toInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const toBoolOrNull = (value) => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
};

const limaToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: LIMA_TZ, year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

const isValidDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());

const stripAccents = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');

const uploadPrefix = (scheduleId) => `/uploads/maintenance/schedule_${scheduleId}/`;

const parseJson = (value, fallback) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
};

// ============================================================
// Configuración: catálogos y tipos de servicio
// ============================================================

const normalizeList = (list, label, errors, { maxItems = 40, maxLength = 80 } = {}) => {
  if (!Array.isArray(list)) {
    errors.push(`La lista "${label}" no es válida`);
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const raw of list) {
    const value = cleanText(raw, maxLength);
    const key = value.toLowerCase();
    if (value && !seen.has(key)) {
      seen.add(key);
      result.push(value);
    }
  }
  if (result.length === 0) errors.push(`La lista "${label}" necesita al menos una opción`);
  if (result.length > maxItems) errors.push(`La lista "${label}" admite como máximo ${maxItems} opciones`);
  return result;
};

const getSettings = async (db = pool) => {
  const { rows } = await db.query(`
    SELECT s.problem_types, s.failure_origins, s.equipment_types, s.parts_warehouse_id,
           COALESCE(w.id, wm.id) AS effective_warehouse_id,
           COALESCE(w.name, wm.name) AS effective_warehouse_name
    FROM maintenance_settings s
    LEFT JOIN warehouses w ON w.id = s.parts_warehouse_id AND w.status = 'active'
    LEFT JOIN LATERAL (
      SELECT id, name FROM warehouses
      WHERE status = 'active'
      ORDER BY is_main DESC NULLS LAST, id
      LIMIT 1
    ) wm ON TRUE
    WHERE s.id = 1
  `);
  const row = rows[0] || {};
  return {
    problem_types: parseJson(row.problem_types, []),
    failure_origins: parseJson(row.failure_origins, []),
    equipment_types: parseJson(row.equipment_types, []),
    parts_warehouse_id: row.parts_warehouse_id || null,
    parts_warehouse: row.effective_warehouse_id
      ? { id: row.effective_warehouse_id, name: row.effective_warehouse_name }
      : null
  };
};

const updateSettings = async (data, userId) => {
  const errors = [];
  const problemTypes = normalizeList(data.problem_types, 'Tipos de problema', errors);
  const failureOrigins = normalizeList(data.failure_origins, 'Origen de la falla', errors);
  const equipmentTypes = normalizeList(data.equipment_types, 'Tipos de equipo', errors, { maxLength: 60 });

  let warehouseId = null;
  if (data.parts_warehouse_id !== undefined && data.parts_warehouse_id !== null && data.parts_warehouse_id !== '') {
    warehouseId = toInt(data.parts_warehouse_id);
    const { rows } = await pool.query(`SELECT id FROM warehouses WHERE id = $1 AND status = 'active'`, [warehouseId]);
    if (!rows[0]) errors.push('El almacén de repuestos no existe o está inactivo');
  }
  if (errors.length) throw new MaintenanceError(errors[0], 400, { errors });

  await pool.query(`
    UPDATE maintenance_settings
    SET problem_types = $1, failure_origins = $2, equipment_types = $3, parts_warehouse_id = $4,
        user_id_modification = $5, date_time_modification = NOW()
    WHERE id = 1
  `, [JSON.stringify(problemTypes), JSON.stringify(failureOrigins), JSON.stringify(equipmentTypes), warehouseId, userId]);
  return getSettings();
};

const normalizeChecklist = (items, errors) => {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) {
    errors.push('El checklist no es válido');
    return [];
  }
  if (items.length > MAX_CHECKLIST_ITEMS) errors.push(`El checklist admite como máximo ${MAX_CHECKLIST_ITEMS} preguntas`);

  const usedIds = new Set();
  return items.slice(0, MAX_CHECKLIST_ITEMS).map((raw, index) => {
    const position = index + 1;
    const label = cleanText(raw?.label, 120);
    if (!label) errors.push(`La pregunta ${position} del checklist no tiene texto`);

    const type = CHECKLIST_ITEM_TYPES.includes(raw?.type) ? raw.type : 'TEXT';
    let options = [];
    if (type !== 'TEXT') {
      const seen = new Set();
      options = (Array.isArray(raw?.options) ? raw.options : [])
        .map((o) => cleanText(o, type === 'CHOICE' ? 40 : 60))
        .filter((o) => {
          const key = o.toLowerCase();
          if (!o || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      if (type === 'CHOICE') {
        if (options.length === 0) options = ['Sí', 'No'];
        if (options.length !== 2) errors.push(`La pregunta "${label || position}" debe tener exactamente 2 respuestas`);
        options = options.slice(0, 2);
      } else {
        if (options.length < 2) errors.push(`La lista de "${label || position}" necesita al menos 2 opciones`);
        if (options.length > 20) errors.push(`La lista de "${label || position}" admite como máximo 20 opciones`);
        options = options.slice(0, 20);
      }
    }

    let id = typeof raw?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.id) ? raw.id : null;
    if (!id || usedIds.has(id)) id = `q-${crypto.randomBytes(4).toString('hex')}`;
    usedIds.add(id);

    return { id, label, type, options, required: raw?.required !== false };
  });
};

const normalizeTypeInput = (data, errors) => {
  const name = cleanText(data.name, 60);
  if (!name) errors.push('El nombre del tipo de servicio es obligatorio');

  const labor = data.default_labor_cost === '' || data.default_labor_cost === undefined || data.default_labor_cost === null
    ? 0
    : Number(data.default_labor_cost);
  if (!Number.isFinite(labor) || labor < 0 || labor > 99999) errors.push('La mano de obra sugerida no es válida');

  const photoRules = {};
  for (const slot of PHOTO_SLOTS) {
    const mode = data.photo_rules?.[slot];
    photoRules[slot] = FIELD_MODES.includes(mode) ? mode : 'OPTIONAL';
  }

  return {
    name,
    description: cleanText(data.description, 255) || null,
    icon: TYPE_ICONS.includes(data.icon) ? data.icon : 'wrench',
    is_active: data.is_active !== false,
    diagnosis_mode: FIELD_MODES.includes(data.diagnosis_mode) ? data.diagnosis_mode : 'OPTIONAL',
    parts_enabled: data.parts_enabled !== false,
    photo_rules: photoRules,
    default_labor_cost: round2(Number.isFinite(labor) ? labor : 0),
    checklist: normalizeChecklist(data.checklist, errors)
  };
};

const TYPE_SELECT = `
  SELECT t.*,
         (SELECT COUNT(*)::int FROM maintenance_services ms
           WHERE ms.service_type_id = t.id AND ms.status = 'active' AND ms.result <> 'PENDIENTE') AS services_count
  FROM maintenance_service_types t
`;

const mapType = (row) => row && ({
  ...row,
  default_labor_cost: Number(row.default_labor_cost || 0),
  photo_rules: parseJson(row.photo_rules, {}),
  checklist: parseJson(row.checklist, [])
});

const getTypes = async ({ onlyActive = false } = {}, db = pool) => {
  const { rows } = await db.query(`
    ${TYPE_SELECT}
    ${onlyActive ? 'WHERE t.is_active = TRUE' : ''}
    ORDER BY t.sort_order, t.id
  `);
  return rows.map(mapType);
};

const getTypeById = async (id, db = pool) => {
  const { rows } = await db.query(`${TYPE_SELECT} WHERE t.id = $1`, [id]);
  return mapType(rows[0]);
};

const buildTypeCode = async (name) => {
  const base = stripAccents(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 26) || 'TIPO';
  const { rows } = await pool.query(`SELECT code FROM maintenance_service_types WHERE code = $1 OR code LIKE $2`, [base, `${base}\\_%`]);
  const used = new Set(rows.map((r) => r.code));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
};

const assertNameAvailable = async (name, excludeId = null) => {
  const { rows } = await pool.query(
    `SELECT id FROM maintenance_service_types WHERE LOWER(name) = LOWER($1) AND ($2::int IS NULL OR id <> $2)`,
    [name, excludeId]
  );
  if (rows[0]) throw new MaintenanceError(`Ya existe un tipo de servicio llamado "${name}"`);
};

const assertKeepsOneActive = async (excludeId) => {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM maintenance_service_types WHERE is_active = TRUE AND id <> $1`,
    [excludeId]
  );
  if (rows[0].total === 0) {
    throw new MaintenanceError('Debe quedar al menos un tipo de servicio activo para que el repartidor pueda registrar mantenimientos');
  }
};

const createType = async (data, userId) => {
  const errors = [];
  const type = normalizeTypeInput(data, errors);
  if (errors.length) throw new MaintenanceError(errors[0], 400, { errors });
  await assertNameAvailable(type.name);

  const code = await buildTypeCode(type.name);
  const { rows: order } = await pool.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM maintenance_service_types');
  const { rows } = await pool.query(`
    INSERT INTO maintenance_service_types
      (code, name, description, icon, sort_order, is_active, diagnosis_mode, parts_enabled,
       photo_rules, default_labor_cost, checklist, user_id_registration)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    RETURNING id
  `, [
    code, type.name, type.description, type.icon, order[0].next, type.is_active, type.diagnosis_mode,
    type.parts_enabled, JSON.stringify(type.photo_rules), type.default_labor_cost,
    JSON.stringify(type.checklist), userId
  ]);
  return getTypeById(rows[0].id);
};

const updateType = async (id, data, userId) => {
  const current = await getTypeById(id);
  if (!current) throw new MaintenanceError('Tipo de servicio no encontrado', 404);

  const errors = [];
  const type = normalizeTypeInput({ ...current, ...data }, errors);
  if (errors.length) throw new MaintenanceError(errors[0], 400, { errors });
  await assertNameAvailable(type.name, id);
  if (current.is_active && !type.is_active) await assertKeepsOneActive(id);

  await pool.query(`
    UPDATE maintenance_service_types
    SET name = $2, description = $3, icon = $4, is_active = $5, diagnosis_mode = $6, parts_enabled = $7,
        photo_rules = $8, default_labor_cost = $9, checklist = $10,
        user_id_modification = $11, date_time_modification = NOW()
    WHERE id = $1
  `, [
    id, type.name, type.description, type.icon, type.is_active, type.diagnosis_mode, type.parts_enabled,
    JSON.stringify(type.photo_rules), type.default_labor_cost, JSON.stringify(type.checklist), userId
  ]);
  return getTypeById(id);
};

const reorderTypes = async (ids, userId) => {
  if (!Array.isArray(ids) || ids.length === 0) throw new MaintenanceError('Orden no válido');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < ids.length; i += 1) {
      await client.query(
        `UPDATE maintenance_service_types SET sort_order = $2, user_id_modification = $3, date_time_modification = NOW() WHERE id = $1`,
        [toInt(ids[i]), i + 1, userId]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return getTypes();
};

const deleteType = async (id) => {
  const current = await getTypeById(id);
  if (!current) throw new MaintenanceError('Tipo de servicio no encontrado', 404);
  const { rows } = await pool.query('SELECT COUNT(*)::int AS total FROM maintenance_services WHERE service_type_id = $1', [id]);
  if (rows[0].total > 0) {
    throw new MaintenanceError(`"${current.name}" ya tiene ${rows[0].total} servicio(s) registrado(s). Desactívalo para que no aparezca en el formulario.`);
  }
  if (current.is_active) await assertKeepsOneActive(id);
  await pool.query('DELETE FROM maintenance_service_types WHERE id = $1', [id]);
  return { id };
};

const getConfig = async () => {
  const [types, settings, warehouses] = await Promise.all([
    getTypes(),
    getSettings(),
    pool.query(`SELECT id, name, is_main FROM warehouses WHERE status = 'active' ORDER BY is_main DESC NULLS LAST, name`)
  ]);
  return {
    types,
    settings,
    warehouses: warehouses.rows,
    severities: SEVERITIES,
    icons: TYPE_ICONS,
    item_types: CHECKLIST_ITEM_TYPES,
    photo_slots: PHOTO_SLOTS
  };
};

// ============================================================
// Formulario del repartidor
// ============================================================

const SCHEDULE_FOR_TECH_SQL = `
  SELECT ms.id, ms.schedule_number, ms.status, ms.customer_id, ms.request_id,
         ms.visit_address, ms.visit_reference, ms.district, ms.latitude, ms.longitude,
         ms.scheduled_date, ms.notes AS schedule_notes,
         mr.request_number, mr.request_type, mr.description AS request_description, mr.priority,
         c.user_id AS customer_user_id, c.dni AS customer_dni,
         c.address AS customer_address, c.district AS customer_district, c.reference AS customer_reference,
         u.full_name AS customer_name, u.phone AS customer_phone
  FROM maintenance_schedules ms
  LEFT JOIN maintenance_requests mr ON mr.id = ms.request_id
  JOIN customers c ON c.id = ms.customer_id
  JOIN users u ON u.id = c.user_id
  WHERE ms.id = $1 AND ms.technician_id = $2
`;

const assertScheduleOpen = (schedule) => {
  if (!schedule) throw new MaintenanceError('Mantenimiento no encontrado o no asignado a ti', 404);
  if (['COMPLETADO', 'COMPLETADA'].includes(schedule.status)) {
    throw new MaintenanceError('Este mantenimiento ya fue registrado', 409, { code: 'ALREADY_COMPLETED' });
  }
  if (['CANCELADO', 'CANCELADA'].includes(schedule.status)) {
    throw new MaintenanceError('Este mantenimiento fue cancelado', 400);
  }
};

const getPartsCatalog = async (warehouseId, db = pool) => {
  const { rows } = await db.query(`
    SELECT p.id, p.code, p.name, p.description, p.image_path,
           COALESCE(p.cost, 0)::float AS unit_cost,
           COALESCE(p.sale_price, 0)::float AS unit_price,
           COALESCE(pws.available_stock, 0)::float AS stock,
           mu.name AS unit_name, mu.abbreviation AS unit_abbreviation,
           COALESCE(mu.allows_decimals, FALSE) AS allows_decimals,
           b.name AS brand
    FROM products p
    LEFT JOIN measurement_units mu ON mu.id = p.unit_id
    LEFT JOIN brands b ON b.id = p.brand_id
    LEFT JOIN product_warehouse_stock pws ON pws.product_id = p.id AND pws.warehouse_id = $1
    WHERE p.product_type = 'ACCESORIO' AND p.status = 'active'
    ORDER BY (COALESCE(pws.available_stock, 0) > 0) DESC, p.name
  `, [warehouseId]);
  return rows;
};

const getCustomerEquipment = async (customerId, db = pool) => {
  const { rows } = await db.query(`
    SELECT ce.id, ce.equipment_type, ce.description, ce.status, ce.out_of_service_at,
           ce.last_service_at, ce.date_time_registration,
           (SELECT COUNT(*)::int FROM maintenance_services ms
             WHERE ms.equipment_id = ce.id AND ms.status = 'active' AND ms.result <> 'PENDIENTE') AS services_count
    FROM customer_equipment ce
    WHERE ce.customer_id = $1
    ORDER BY ce.last_service_at DESC NULLS LAST, ce.id DESC
  `, [customerId]);
  return rows;
};

const getTechnicianForm = async (scheduleId, technicianId) => {
  const { rows } = await pool.query(SCHEDULE_FOR_TECH_SQL, [scheduleId, technicianId]);
  const schedule = rows[0];
  assertScheduleOpen(schedule);

  const settings = await getSettings();
  const [types, equipment, parts, history, service] = await Promise.all([
    getTypes({ onlyActive: true }),
    getCustomerEquipment(schedule.customer_id),
    settings.parts_warehouse ? getPartsCatalog(settings.parts_warehouse.id) : Promise.resolve([]),
    pool.query(`
      SELECT msv.id, msv.service_number, msv.completion_datetime, msv.result, msv.equipment_label,
             COALESCE(mst.name, msv.service_type) AS type_name, tech.full_name AS technician_name
      FROM maintenance_services msv
      LEFT JOIN maintenance_service_types mst ON mst.id = msv.service_type_id
      LEFT JOIN users tech ON tech.id = msv.technician_id
      WHERE msv.customer_id = $1 AND msv.status = 'active' AND msv.result <> 'PENDIENTE'
      ORDER BY msv.completion_datetime DESC NULLS LAST
      LIMIT 5
    `, [schedule.customer_id]),
    pool.query(`SELECT id, service_number, arrival_datetime FROM maintenance_services WHERE schedule_id = $1 AND status = 'active' LIMIT 1`, [scheduleId])
  ]);

  const requestCode = (schedule.request_type || '').toUpperCase();
  const suggested = types.find((t) => t.code === requestCode) || null;

  return {
    schedule: {
      ...schedule,
      service_id: service.rows[0]?.id || null,
      service_number: service.rows[0]?.service_number || null,
      arrival_datetime: service.rows[0]?.arrival_datetime || null
    },
    types: types.map(({ services_count, ...t }) => t),
    suggested_type_id: suggested?.id || null,
    settings: {
      problem_types: settings.problem_types,
      failure_origins: settings.failure_origins,
      equipment_types: settings.equipment_types,
      severities: SEVERITIES,
      parts_warehouse: settings.parts_warehouse
    },
    equipment,
    parts_catalog: parts,
    history: history.rows,
    upload_prefix: uploadPrefix(scheduleId),
    today: limaToday()
  };
};

const saveServicePhoto = async (scheduleId, technicianId, slot, file) => {
  if (!UPLOAD_SLOTS.includes(slot)) throw new MaintenanceError('Tipo de foto no válido');
  if (!file) throw new MaintenanceError('No se recibió la imagen');

  const { rows } = await pool.query(SCHEDULE_FOR_TECH_SQL, [scheduleId, technicianId]);
  assertScheduleOpen(rows[0]);

  const ext = file.mimetype === 'image/png' ? 'png' : (file.mimetype === 'image/webp' ? 'webp' : 'jpg');
  const key = `maintenance/schedule_${scheduleId}/${slot.toLowerCase()}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`;
  await s3Service.uploadFile(key, file.buffer, file.mimetype);
  return { slot, url: `/uploads/${key}` };
};

/**
 * Valida y normaliza lo que envía el formulario según el tipo de servicio elegido.
 * Devuelve el registro listo para guardar o lanza MaintenanceError con la lista de errores.
 */
const validateCompletion = (payload, { type, settings, scheduleId, today }) => {
  const errors = [];
  const prefix = uploadPrefix(scheduleId);

  // Equipo atendido (existente del cliente o uno nuevo)
  const equipmentId = toInt(payload.equipment_id);
  const newEquipmentType = cleanText(payload.new_equipment_type, 60);
  const newEquipmentDescription = cleanText(payload.new_equipment_description, 120) || null;
  if (!equipmentId) {
    if (!newEquipmentType) errors.push('Selecciona el equipo atendido');
    else if (!settings.equipment_types.includes(newEquipmentType)) errors.push('El tipo de equipo no es válido');
  }

  // Checklist del tipo (se guarda una copia con las preguntas tal como estaban hoy)
  const answersIn = payload.checklist_answers && typeof payload.checklist_answers === 'object' ? payload.checklist_answers : {};
  const checklistAnswers = (type.checklist || []).map((q) => {
    let answer = typeof answersIn[q.id] === 'string' ? cleanMultiline(answersIn[q.id], 300) : '';
    if (answer && q.type !== 'TEXT' && !q.options.includes(answer)) {
      errors.push(`Respuesta no válida en "${q.label}"`);
      answer = '';
    }
    if (q.required && !answer) errors.push(`Completa el checklist: "${q.label}"`);
    return { id: q.id, label: q.label, type: q.type, options: q.options, required: q.required, answer: answer || null };
  });

  const result = RESULTS.includes(payload.result) ? payload.result : null;
  if (!result) errors.push('Selecciona el resultado del servicio');

  // Diagnóstico técnico
  let problemType = null;
  let severity = null;
  let failureOrigin = null;
  if (type.diagnosis_mode !== 'HIDDEN') {
    problemType = cleanText(payload.problem_type, 80) || null;
    severity = SEVERITIES.includes(payload.severity) ? payload.severity : null;
    failureOrigin = cleanText(payload.failure_origin, 80) || null;
    if (problemType && !settings.problem_types.includes(problemType)) errors.push('El tipo de problema no es válido');
    if (payload.severity && !severity) errors.push('El nivel de gravedad no es válido');
    if (failureOrigin && !settings.failure_origins.includes(failureOrigin)) errors.push('El origen del problema no es válido');
    if (type.diagnosis_mode === 'REQUIRED') {
      if (!problemType) errors.push('Selecciona el tipo de problema');
      if (!severity) errors.push('Selecciona el nivel de gravedad');
    }
  }

  const actionsTaken = cleanMultiline(payload.actions_taken, 500);
  if (actionsTaken.length < 3) errors.push('Describe las acciones realizadas');
  const recommendations = cleanMultiline(payload.recommendations, 300) || null;

  // Repuestos (cantidades; el precio de venta lo pone el catálogo)
  const partsMap = new Map();
  if (type.parts_enabled && Array.isArray(payload.parts)) {
    if (payload.parts.length > MAX_PARTS) errors.push(`Máximo ${MAX_PARTS} repuestos por servicio`);
    for (const raw of payload.parts.slice(0, MAX_PARTS)) {
      const productId = toInt(raw?.product_id);
      const quantity = Number(raw?.quantity);
      if (!productId || !Number.isFinite(quantity) || quantity <= 0 || quantity > 9999) {
        errors.push('Hay un repuesto con cantidad no válida');
        continue;
      }
      partsMap.set(productId, round2((partsMap.get(productId) || 0) + quantity));
    }
  }

  const laborRaw = payload.labor_cost === '' || payload.labor_cost === undefined || payload.labor_cost === null ? 0 : Number(payload.labor_cost);
  if (!Number.isFinite(laborRaw) || laborRaw < 0 || laborRaw > 99999) errors.push('La mano de obra no es válida');
  const laborCost = round2(Number.isFinite(laborRaw) ? Math.max(0, laborRaw) : 0);

  // Evidencia fotográfica según las reglas del tipo
  const photoRules = type.photo_rules || {};
  const photosBySlot = {};
  if (Array.isArray(payload.photos)) {
    for (const photo of payload.photos) {
      const slot = photo?.slot;
      const url = typeof photo?.url === 'string' ? photo.url : '';
      if (!PHOTO_SLOTS.includes(slot) || photoRules[slot] === 'HIDDEN' || !url) continue;
      if (!url.startsWith(prefix)) {
        errors.push('Una de las fotos no pertenece a este servicio');
        continue;
      }
      photosBySlot[slot] = url;
    }
  }
  for (const slot of PHOTO_SLOTS) {
    if (photoRules[slot] === 'REQUIRED' && !photosBySlot[slot]) errors.push(`Falta la foto "${PHOTO_LABELS[slot]}"`);
  }
  const photos = PHOTO_SLOTS.filter((slot) => photosBySlot[slot]).map((slot) => ({ slot, url: photosBySlot[slot] }));

  // Seguridad (solo INOPERATIVO)
  let customerInformed = null;
  let outOfService = null;
  if (result === 'INOPERATIVO') {
    customerInformed = toBoolOrNull(payload.customer_informed);
    outOfService = toBoolOrNull(payload.equipment_out_of_service);
    if (customerInformed === null) errors.push('Indica si se informó al cliente del riesgo');
    if (outOfService === null) errors.push('Indica si el equipo quedó fuera de uso');
  }

  // Seguimiento
  const followUp = payload.follow_up_required === true || payload.follow_up_required === 'true';
  const followUpReason = followUp ? cleanText(payload.follow_up_reason, 255) : '';
  const pendingWork = followUp ? cleanMultiline(payload.follow_up_pending_work, 1000) : '';
  let nextDate = payload.next_maintenance_date || null;
  if (nextDate && !isValidDate(nextDate)) {
    errors.push('La fecha de la próxima visita no es válida');
    nextDate = null;
  } else if (nextDate && nextDate < today) {
    errors.push('La fecha de la próxima visita no puede ser anterior a hoy');
  }
  if (followUp) {
    if (!followUpReason) errors.push('Indica el motivo del seguimiento');
    if (!pendingWork) errors.push('Describe el trabajo pendiente');
    if (!nextDate) errors.push('Indica la fecha de la próxima visita');
  }

  // Conformidad del cliente
  const conformityName = cleanText(payload.conformity_name, 120);
  const conformityDni = cleanText(payload.conformity_dni, 15).toUpperCase();
  const signature = typeof payload.customer_signature === 'string' ? payload.customer_signature : '';
  if (conformityName.length < 3) errors.push('Ingresa el nombre de quien da la conformidad');
  if (!/^[A-Z0-9]{8,12}$/.test(conformityDni)) errors.push('Ingresa un DNI válido (8 dígitos) o carné de extranjería');
  if (!signature) errors.push('Falta la firma del cliente');
  else if (!signature.startsWith(prefix)) errors.push('La firma no pertenece a este servicio');
  if (payload.customer_conformity !== true) errors.push('Confirma que el cliente fue informado y está conforme');

  if (errors.length) throw new MaintenanceError(errors[0], 400, { errors });

  return {
    equipmentId,
    newEquipmentType,
    newEquipmentDescription,
    checklistAnswers,
    result,
    problemType,
    severity,
    failureOrigin,
    actionsTaken,
    recommendations,
    parts: [...partsMap.entries()].map(([productId, quantity]) => ({ productId, quantity })),
    laborCost,
    photos,
    customerInformed,
    outOfService,
    followUp,
    followUpReason: followUp ? followUpReason : null,
    pendingWork: followUp ? pendingWork : null,
    nextDate,
    conformityName,
    conformityDni,
    signature
  };
};

/**
 * Cierra el servicio de un mantenimiento asignado al técnico en UNA transacción:
 * equipo, checklist, diagnóstico, repuestos (SALIDA de inventario), costos, fotos, seguridad,
 * seguimiento y conformidad. Marca la programación y la solicitud como COMPLETADO.
 */
const completeTechnicalService = async (scheduleId, technicianId, payload) => {
  const client = await pool.connect();
  let summary;
  try {
    await client.query('BEGIN');

    const { rows: scheduleRows } = await client.query(`${SCHEDULE_FOR_TECH_SQL} FOR UPDATE OF ms`, [scheduleId, technicianId]);
    const schedule = scheduleRows[0];
    assertScheduleOpen(schedule);

    const typeId = toInt(payload.service_type_id);
    const type = typeId ? await getTypeById(typeId, client) : null;
    if (!type || !type.is_active) throw new MaintenanceError('Selecciona un tipo de servicio válido');

    const settings = await getSettings(client);
    const data = validateCompletion(payload, { type, settings, scheduleId, today: limaToday() });

    // Equipo atendido
    let equipment;
    if (data.equipmentId) {
      const { rows } = await client.query(
        'SELECT id, equipment_type, description FROM customer_equipment WHERE id = $1 AND customer_id = $2 FOR UPDATE',
        [data.equipmentId, schedule.customer_id]
      );
      if (!rows[0]) throw new MaintenanceError('El equipo seleccionado no pertenece a este cliente');
      equipment = rows[0];
    } else {
      const { rows } = await client.query(`
        INSERT INTO customer_equipment (customer_id, equipment_type, description, user_id_registration)
        VALUES ($1, $2, $3, $4)
        RETURNING id, equipment_type, description
      `, [schedule.customer_id, data.newEquipmentType, data.newEquipmentDescription, technicianId]);
      equipment = rows[0];
    }
    const equipmentLabel = [equipment.equipment_type, equipment.description].filter(Boolean).join(' · ').slice(0, 190);

    // Servicio (se crea al marcar "Llegué"; si no se marcó, se crea ahora)
    let { rows: serviceRows } = await client.query(
      `SELECT id, service_number, arrival_datetime FROM maintenance_services
       WHERE schedule_id = $1 AND status = 'active' ORDER BY id LIMIT 1 FOR UPDATE`,
      [scheduleId]
    );
    if (!serviceRows[0]) {
      ({ rows: serviceRows } = await client.query(`
        INSERT INTO maintenance_services (
          schedule_id, customer_id, technician_id, service_type, work_description, result,
          arrival_datetime, status, user_id_registration
        ) VALUES ($1, $2, $3, $4, $5, 'PENDIENTE', NOW(), 'active', $3)
        RETURNING id, service_number, arrival_datetime
      `, [scheduleId, schedule.customer_id, technicianId, type.code, schedule.request_description || 'Servicio de mantenimiento']));
    }
    const service = serviceRows[0];

    // Repuestos: precio de venta del catálogo + salida de inventario del almacén de repuestos
    let partsCost = 0;
    const partsSaved = [];
    if (data.parts.length) {
      const warehouse = settings.parts_warehouse;
      if (!warehouse) throw new MaintenanceError('No hay un almacén activo para descontar los repuestos');
      const { rows: products } = await client.query(`
        SELECT p.id, p.name, p.product_type, p.status, COALESCE(p.cost, 0) AS cost, COALESCE(p.sale_price, 0) AS sale_price,
               mu.name AS unit_name, COALESCE(mu.allows_decimals, FALSE) AS allows_decimals
        FROM products p
        LEFT JOIN measurement_units mu ON mu.id = p.unit_id
        WHERE p.id = ANY($1::int[])
      `, [data.parts.map((p) => p.productId)]);
      const byId = new Map(products.map((p) => [p.id, p]));

      for (const part of data.parts) {
        const product = byId.get(part.productId);
        if (!product || product.product_type !== 'ACCESORIO' || product.status !== 'active') {
          throw new MaintenanceError('Uno de los repuestos ya no está disponible en el catálogo de accesorios');
        }
        if (!product.allows_decimals && !Number.isInteger(part.quantity)) {
          throw new MaintenanceError(`La cantidad de "${product.name}" debe ser un número entero`);
        }
        let movement;
        try {
          movement = await inventoryService.updateStock({
            product_id: product.id,
            warehouse_id: warehouse.id,
            movement_type: 'SALIDA',
            quantity: part.quantity,
            reason: `Repuesto usado en mantenimiento ${service.service_number}`,
            reference_document: service.service_number
          }, technicianId, client);
        } catch (stockError) {
          const detail = /Disponible: ([\d.]+)/.exec(stockError.message);
          throw new MaintenanceError(
            detail
              ? `Stock insuficiente de "${product.name}" en ${warehouse.name}. Disponible: ${Number(detail[1])}`
              : stockError.message
          );
        }
        await client.query('UPDATE inventory_movements SET maintenance_service_id = $1 WHERE id = $2', [service.id, movement.id]);

        const unitCost = round2(product.cost);
        const unitPrice = round2(product.sale_price);
        const subtotal = round2(unitPrice * part.quantity);
        partsCost = round2(partsCost + subtotal);
        await client.query(`
          INSERT INTO maintenance_service_parts
            (service_id, product_id, product_name, unit_name, quantity, unit_cost, unit_price, subtotal, warehouse_id, inventory_movement_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `, [service.id, product.id, product.name, product.unit_name, part.quantity, unitCost, unitPrice, subtotal, warehouse.id, movement.id]);
        partsSaved.push({ name: product.name, quantity: part.quantity, subtotal });
      }
    }
    const totalCost = round2(partsCost + data.laborCost);

    const { rows: updated } = await client.query(`
      UPDATE maintenance_services
      SET service_type_id = $2, service_type = $3, equipment_id = $4, equipment_label = $5,
          checklist_answers = $6, result = $7, problem_type = $8, severity = $9, failure_origin = $10,
          actions_taken = $11, recommendations = $12, photos = $13,
          labor_cost = $14, parts_cost = $15, total_cost = $16,
          parts_replaced = $17,
          customer_informed = $18, equipment_out_of_service = $19,
          follow_up_required = $20, follow_up_reason = $21, follow_up_pending_work = $22,
          follow_up_notes = $23, follow_up_status = $24, next_maintenance_date = $25,
          conformity_name = $26, conformity_dni = $27, customer_signature = $28, customer_conformity = TRUE,
          technician_id = $29,
          arrival_datetime = COALESCE(arrival_datetime, NOW()),
          departure_datetime = NOW(), completion_datetime = NOW(),
          duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - COALESCE(arrival_datetime, NOW()))) / 60))::int,
          user_id_modification = $29, date_time_modification = NOW()
      WHERE id = $1
      RETURNING id, service_number, completion_datetime, duration_minutes
    `, [
      service.id, type.id, type.code, equipment.id, equipmentLabel,
      JSON.stringify(data.checklistAnswers), data.result, data.problemType, data.severity, data.failureOrigin,
      data.actionsTaken, data.recommendations, JSON.stringify(data.photos),
      data.laborCost, partsCost, totalCost,
      JSON.stringify(partsSaved),
      data.customerInformed, data.outOfService,
      data.followUp, data.followUpReason, data.pendingWork,
      data.followUp ? data.pendingWork : null, data.followUp ? 'PENDIENTE' : null, data.nextDate,
      data.conformityName, data.conformityDni, data.signature,
      technicianId
    ]);

    // Estado del equipo: fuera de uso solo si quedó inoperativo y se retiró de uso
    const outOfService = data.result === 'INOPERATIVO' && data.outOfService === true;
    await client.query(`
      UPDATE customer_equipment
      SET status = $2,
          out_of_service_at = CASE WHEN $4::boolean THEN NOW() ELSE NULL END,
          last_service_id = $3, last_service_at = NOW(), date_time_modification = NOW()
      WHERE id = $1
    `, [equipment.id, outOfService ? 'FUERA_DE_USO' : 'OPERATIVO', service.id, outOfService]);

    // Una nueva visita al cliente atiende sus seguimientos pendientes (del mismo equipo o sin equipo)
    await client.query(`
      UPDATE maintenance_services
      SET follow_up_status = 'ATENDIDO', follow_up_resolved_at = NOW(), follow_up_resolved_by = $3,
          follow_up_resolved_service_id = $1,
          follow_up_resolution_notes = 'Atendido en el servicio ' || $4::text
      WHERE customer_id = $2 AND follow_up_status = 'PENDIENTE' AND id <> $1
        AND (equipment_id IS NULL OR equipment_id = $5)
    `, [service.id, schedule.customer_id, technicianId, service.service_number, equipment.id]);

    await client.query(`
      UPDATE maintenance_schedules
      SET status = 'COMPLETADO', user_id_modification = $2, date_time_modification = NOW()
      WHERE id = $1
    `, [scheduleId, technicianId]);
    if (schedule.request_id) {
      await client.query(`
        UPDATE maintenance_requests
        SET status = 'COMPLETADO', completed_datetime = NOW(), user_id_modification = $2, date_time_modification = NOW()
        WHERE id = $1
      `, [schedule.request_id, technicianId]);
    }

    await client.query('COMMIT');

    summary = {
      service_id: updated[0].id,
      service_number: updated[0].service_number,
      duration_minutes: updated[0].duration_minutes,
      completion_datetime: updated[0].completion_datetime,
      customer_id: schedule.customer_id,
      customer_user_id: schedule.customer_user_id,
      customer_name: schedule.customer_name,
      type_name: type.name,
      result: data.result,
      equipment_label: equipmentLabel,
      equipment_out_of_service: outOfService,
      follow_up_required: data.followUp,
      next_maintenance_date: data.nextDate,
      total_cost: totalCost,
      technician_id: technicianId
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return summary;
};

// ============================================================
// Gerencia / Base: historial, detalle, seguimientos y reportes
// ============================================================

const buildServiceFilters = (filters, startIndex = 1) => {
  const conditions = [`msv.status = 'active'`, `msv.result <> 'PENDIENTE'`, 'msv.completion_datetime IS NOT NULL'];
  const params = [];
  let i = startIndex;
  const add = (sql, value) => {
    conditions.push(sql.replace(/\?/g, `$${i}`));
    params.push(value);
    i += 1;
  };

  if (isValidDate(filters.date_from)) add(`${DONE_DATE_SQL} >= ?::date`, filters.date_from);
  if (isValidDate(filters.date_to)) add(`${DONE_DATE_SQL} <= ?::date`, filters.date_to);
  if (toInt(filters.customer_id)) add('msv.customer_id = ?', toInt(filters.customer_id));
  if (toInt(filters.equipment_id)) add('msv.equipment_id = ?', toInt(filters.equipment_id));
  if (toInt(filters.technician_id)) add('msv.technician_id = ?', toInt(filters.technician_id));
  if (toInt(filters.service_type_id)) add('msv.service_type_id = ?', toInt(filters.service_type_id));
  if (RESULTS.includes(filters.result)) add('msv.result = ?', filters.result);
  if (['PENDIENTE', 'ATENDIDO'].includes(filters.follow_up)) add('msv.follow_up_status = ?', filters.follow_up);
  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  searchTerms(cleanText(filters.search, 80)).forEach((term) => {
    add(`${SERVICE_SEARCH_HAYSTACK_SQL} LIKE ?`, `%${term}%`);
  });
  return { where: conditions.join(' AND '), params, nextIndex: i };
};

const SERVICE_FROM = `
  FROM maintenance_services msv
  JOIN customers c ON c.id = msv.customer_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN users tech ON tech.id = msv.technician_id
  LEFT JOIN maintenance_service_types mst ON mst.id = msv.service_type_id
`;

const listServices = async (filters = {}) => {
  const page = Math.max(1, parseInt(filters.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(filters.limit, 10) || 10));
  const { where, params, nextIndex } = buildServiceFilters(filters);

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total ${SERVICE_FROM} WHERE ${where}`, params);
  const total = countResult.rows[0].total;

  const { rows } = await pool.query(`
    SELECT msv.id, msv.service_number, msv.completion_datetime, msv.arrival_datetime, msv.duration_minutes,
           msv.customer_id, u.full_name AS customer_name, u.phone AS customer_phone,
           c.address AS customer_address, c.district AS customer_district,
           msv.technician_id, tech.full_name AS technician_name,
           msv.service_type, msv.service_type_id, COALESCE(mst.name, msv.service_type) AS type_name, mst.icon AS type_icon,
           msv.equipment_id, msv.equipment_label, msv.result, msv.severity, msv.problem_type, msv.failure_origin,
           msv.actions_taken, msv.labor_cost::float, msv.parts_cost::float, msv.total_cost::float,
           msv.follow_up_required, msv.follow_up_status, msv.next_maintenance_date,
           msv.equipment_out_of_service, msv.customer_conformity,
           jsonb_array_length(COALESCE(msv.photos, '[]'::jsonb)) AS photos_count,
           (SELECT COUNT(*)::int FROM maintenance_service_parts p WHERE p.service_id = msv.id) AS parts_count
    ${SERVICE_FROM}
    WHERE ${where}
    ORDER BY msv.completion_datetime DESC, msv.id DESC
    LIMIT $${nextIndex} OFFSET $${nextIndex + 1}
  `, [...params, limit, (page - 1) * limit]);

  return {
    data: rows,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
  };
};

const getServiceDetail = async (id) => {
  const { rows } = await pool.query(`
    SELECT msv.*, msv.labor_cost::float AS labor_cost, msv.parts_cost::float AS parts_cost, msv.total_cost::float AS total_cost,
           COALESCE(mst.name, msv.service_type) AS type_name, mst.icon AS type_icon, mst.code AS type_code,
           u.full_name AS customer_name, u.phone AS customer_phone,
           c.address AS customer_address, c.district AS customer_district, c.reference AS customer_reference, c.dni AS customer_dni,
           tech.full_name AS technician_name, editor.full_name AS registered_by_name,
           ms.schedule_number, ms.scheduled_date, mr.request_number, mr.description AS request_description,
           ce.equipment_type, ce.description AS equipment_description, ce.status AS equipment_status,
           resolver.full_name AS follow_up_resolved_by_name, rs.service_number AS follow_up_resolved_service_number
    FROM maintenance_services msv
    JOIN customers c ON c.id = msv.customer_id
    JOIN users u ON u.id = c.user_id
    LEFT JOIN users tech ON tech.id = msv.technician_id
    LEFT JOIN users editor ON editor.id = COALESCE(msv.user_id_modification, msv.user_id_registration)
    LEFT JOIN maintenance_service_types mst ON mst.id = msv.service_type_id
    LEFT JOIN maintenance_schedules ms ON ms.id = msv.schedule_id
    LEFT JOIN maintenance_requests mr ON mr.id = ms.request_id
    LEFT JOIN customer_equipment ce ON ce.id = msv.equipment_id
    LEFT JOIN users resolver ON resolver.id = msv.follow_up_resolved_by
    LEFT JOIN maintenance_services rs ON rs.id = msv.follow_up_resolved_service_id
    WHERE msv.id = $1
  `, [id]);
  const service = rows[0];
  if (!service) return null;

  const { rows: parts } = await pool.query(`
    SELECT sp.id, sp.product_id, sp.product_name, sp.unit_name, sp.quantity::float, sp.unit_cost::float,
           sp.unit_price::float, sp.subtotal::float, w.name AS warehouse_name, p.image_path
    FROM maintenance_service_parts sp
    LEFT JOIN warehouses w ON w.id = sp.warehouse_id
    LEFT JOIN products p ON p.id = sp.product_id
    WHERE sp.service_id = $1
    ORDER BY sp.id
  `, [id]);

  return {
    ...service,
    photos: parseJson(service.photos, []),
    checklist_answers: parseJson(service.checklist_answers, []),
    parts
  };
};

const resolveFollowUp = async (id, userId, notes) => {
  const { rows } = await pool.query(`
    UPDATE maintenance_services
    SET follow_up_status = 'ATENDIDO', follow_up_resolved_at = NOW(), follow_up_resolved_by = $2,
        follow_up_resolution_notes = $3, user_id_modification = $2, date_time_modification = NOW()
    WHERE id = $1 AND follow_up_status = 'PENDIENTE'
    RETURNING id
  `, [id, userId, cleanText(notes, 255) || 'Marcado como atendido por Gerencia/Base']);
  if (!rows[0]) throw new MaintenanceError('El seguimiento no existe o ya fue atendido', 404);
  return rows[0];
};

const getReports = async (filters = {}) => {
  // Mismo filtro para todas las secciones (fecha de cierre en hora Lima, técnico, tipo)
  const scoped = {
    date_from: filters.date_from,
    date_to: filters.date_to,
    technician_id: filters.technician_id,
    service_type_id: filters.service_type_id
  };
  const { where, params } = buildServiceFilters(scoped);

  const [summary, byType, problems, origins, severities, parts, technicians, followUps, outOfService] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE msv.result = 'OK')::int AS ok,
             COUNT(*) FILTER (WHERE msv.result = 'CON_DEFECTO')::int AS with_defects,
             COUNT(*) FILTER (WHERE msv.result = 'INOPERATIVO')::int AS inoperative,
             COUNT(*) FILTER (WHERE msv.follow_up_required)::int AS follow_ups,
             COALESCE(SUM(msv.labor_cost), 0)::float AS labor_cost,
             COALESCE(SUM(msv.parts_cost), 0)::float AS parts_cost,
             COALESCE(SUM(msv.total_cost), 0)::float AS total_cost,
             COALESCE(ROUND(AVG(msv.total_cost), 2), 0)::float AS avg_cost,
             COALESCE(ROUND(AVG(msv.duration_minutes)), 0)::int AS avg_duration,
             COUNT(DISTINCT msv.customer_id)::int AS customers
      ${SERVICE_FROM} WHERE ${where}
    `, params),
    pool.query(`
      SELECT t.id, t.name, t.icon, t.is_active, COUNT(msv.id)::int AS total,
             COUNT(msv.id) FILTER (WHERE msv.result = 'INOPERATIVO')::int AS inoperative
      FROM maintenance_service_types t
      LEFT JOIN (SELECT msv.* ${SERVICE_FROM} WHERE ${where}) msv ON msv.service_type_id = t.id
      GROUP BY t.id
      HAVING t.is_active OR COUNT(msv.id) > 0
      ORDER BY t.sort_order, t.id
    `, params),
    pool.query(`
      SELECT msv.problem_type AS label, COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE msv.severity IN ('GRAVE', 'CRITICO'))::int AS severe,
             MODE() WITHIN GROUP (ORDER BY msv.failure_origin) AS top_origin
      ${SERVICE_FROM} WHERE ${where} AND msv.problem_type IS NOT NULL
      GROUP BY msv.problem_type ORDER BY total DESC, label LIMIT 10
    `, params),
    pool.query(`
      SELECT msv.failure_origin AS label, COUNT(*)::int AS total
      ${SERVICE_FROM} WHERE ${where} AND msv.failure_origin IS NOT NULL
      GROUP BY msv.failure_origin ORDER BY total DESC, label LIMIT 10
    `, params),
    pool.query(`
      SELECT msv.severity AS label, COUNT(*)::int AS total
      ${SERVICE_FROM} WHERE ${where} AND msv.severity IS NOT NULL
      GROUP BY msv.severity
    `, params),
    pool.query(`
      SELECT sp.product_id, sp.product_name AS name, MAX(sp.unit_name) AS unit_name,
             SUM(sp.quantity)::float AS quantity, SUM(sp.subtotal)::float AS cost,
             COUNT(DISTINCT sp.service_id)::int AS services,
             MAX(COALESCE(p.available_stock, 0))::float AS current_stock,
             MAX(COALESCE(p.minimum_stock, 0))::float AS minimum_stock
      FROM maintenance_service_parts sp
      JOIN (SELECT msv.id ${SERVICE_FROM} WHERE ${where}) msv ON msv.id = sp.service_id
      LEFT JOIN products p ON p.id = sp.product_id
      GROUP BY sp.product_id, sp.product_name
      ORDER BY cost DESC, quantity DESC
    `, params),
    pool.query(`
      SELECT msv.technician_id AS id, COALESCE(tech.full_name, 'Sin técnico') AS name,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE msv.result = 'OK')::int AS ok,
             COUNT(*) FILTER (WHERE msv.result = 'CON_DEFECTO')::int AS with_defects,
             COUNT(*) FILTER (WHERE msv.result = 'INOPERATIVO')::int AS inoperative,
             COUNT(*) FILTER (WHERE msv.follow_up_required)::int AS follow_ups,
             COALESCE(ROUND(AVG(msv.duration_minutes)), 0)::int AS avg_duration,
             COALESCE(SUM(msv.parts_cost), 0)::float AS parts_cost,
             COALESCE(SUM(msv.labor_cost), 0)::float AS labor_cost,
             COALESCE(SUM(msv.total_cost), 0)::float AS total_cost,
             COUNT(DISTINCT msv.customer_id)::int AS customers,
             MAX(msv.completion_datetime) AS last_service_at
      ${SERVICE_FROM} WHERE ${where}
      GROUP BY msv.technician_id, tech.full_name
      ORDER BY total DESC, name
    `, params),
    // Seguimientos: estado actual (no depende del rango de fechas)
    pool.query(`
      SELECT msv.id, msv.service_number, msv.completion_datetime, msv.next_maintenance_date,
             msv.follow_up_reason, msv.follow_up_pending_work, msv.equipment_label, msv.result,
             COALESCE(mst.name, msv.service_type) AS type_name,
             msv.customer_id, u.full_name AS customer_name, u.phone AS customer_phone,
             c.address AS customer_address, c.district AS customer_district,
             tech.full_name AS technician_name,
             (msv.next_maintenance_date - (NOW() AT TIME ZONE '${LIMA_TZ}')::date)::int AS days_left
      ${SERVICE_FROM}
      WHERE msv.status = 'active' AND msv.follow_up_status = 'PENDIENTE'
      ORDER BY msv.next_maintenance_date ASC NULLS LAST, msv.completion_datetime ASC
    `),
    pool.query(`
      SELECT ce.id, ce.equipment_type, ce.description, ce.out_of_service_at, ce.customer_id,
             u.full_name AS customer_name, c.address AS customer_address, c.district AS customer_district
      FROM customer_equipment ce
      JOIN customers c ON c.id = ce.customer_id
      JOIN users u ON u.id = c.user_id
      WHERE ce.status = 'FUERA_DE_USO'
      ORDER BY ce.out_of_service_at DESC NULLS LAST
    `)
  ]);

  return {
    summary: summary.rows[0],
    by_type: byType.rows,
    problems: problems.rows,
    origins: origins.rows,
    severities: SEVERITIES.map((s) => ({ label: s, total: severities.rows.find((r) => r.label === s)?.total || 0 })),
    parts: parts.rows,
    technicians: technicians.rows,
    pending_follow_ups: followUps.rows,
    out_of_service: outOfService.rows
  };
};

/**
 * Calendario de mantenimiento (Gerencia / Base). Eventos por fecha (hora de Lima):
 * - FOLLOW_UP          seguimiento registrado por el técnico (next_maintenance_date con "Requiere seguimiento")
 * - NEXT_MAINTENANCE   próximo mantenimiento sugerido por el técnico (sin seguimiento)
 * - SCHEDULED          visita programada / en proceso (maintenance_schedules aún no realizada)
 * - DONE               servicio realizado (fecha de registro)
 */
const getCalendar = async (filters = {}) => {
  const today = limaToday();
  const from = isValidDate(filters.from) ? filters.from : today;
  const to = isValidDate(filters.to) ? filters.to : from;
  if (to < from) throw new MaintenanceError('Rango de fechas no válido');
  const days = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000;
  if (days > 120) throw new MaintenanceError('El calendario admite como máximo 120 días por consulta');

  const technicianId = toInt(filters.technician_id);
  const typeId = toInt(filters.service_type_id);
  const params = [from, to, technicianId, typeId];

  const SERVICE_COLUMNS = `
    msv.id AS service_id, msv.service_number, msv.result, msv.equipment_label,
    msv.follow_up_required, msv.follow_up_status, msv.follow_up_reason, msv.follow_up_pending_work,
    msv.next_maintenance_date::text AS next_date, msv.completion_datetime, msv.total_cost::float AS total_cost,
    msv.customer_id, u.full_name AS customer_name, u.phone AS customer_phone,
    c.address AS customer_address, c.district AS customer_district,
    COALESCE(mst.name, msv.service_type) AS type_name, mst.icon AS type_icon,
    msv.technician_id, tech.full_name AS technician_name
  `;
  const SERVICE_SCOPE = `
    msv.status = 'active' AND msv.result <> 'PENDIENTE'
    AND ($3::int IS NULL OR msv.technician_id = $3)
    AND ($4::int IS NULL OR msv.service_type_id = $4)
  `;

  const [planned, scheduled, done] = await Promise.all([
    pool.query(`
      SELECT ${SERVICE_COLUMNS}, msv.next_maintenance_date::text AS date
      ${SERVICE_FROM}
      WHERE ${SERVICE_SCOPE} AND msv.next_maintenance_date BETWEEN $1::date AND $2::date
    `, params),
    pool.query(`
      SELECT ms.id AS schedule_id, ms.schedule_number, ms.status AS schedule_status,
             ms.scheduled_date::text AS date, ms.scheduled_time_from::text AS time_from, ms.scheduled_time_to::text AS time_to,
             mr.request_number, mr.request_type, mr.description AS request_description, mr.priority,
             ms.customer_id, u.full_name AS customer_name, u.phone AS customer_phone,
             COALESCE(ms.visit_address, c.address) AS customer_address,
             CASE WHEN ms.visit_address IS NULL THEN c.district END AS customer_district,
             COALESCE(mst.name, INITCAP(mr.request_type)) AS type_name, mst.icon AS type_icon,
             ms.technician_id, tech.full_name AS technician_name
      FROM maintenance_schedules ms
      LEFT JOIN maintenance_requests mr ON mr.id = ms.request_id
      JOIN customers c ON c.id = ms.customer_id
      JOIN users u ON u.id = c.user_id
      LEFT JOIN users tech ON tech.id = ms.technician_id
      LEFT JOIN maintenance_service_types mst ON mst.code = UPPER(mr.request_type)
      WHERE ms.scheduled_date BETWEEN $1::date AND $2::date
        AND ms.status NOT IN ('COMPLETADO', 'COMPLETADA', 'CANCELADO', 'CANCELADA')
        AND ($3::int IS NULL OR ms.technician_id = $3)
        AND ($4::int IS NULL OR mst.id = $4)
    `, params),
    pool.query(`
      SELECT ${SERVICE_COLUMNS}, ${DONE_DATE_SQL}::text AS date
      ${SERVICE_FROM}
      WHERE ${SERVICE_SCOPE} AND msv.completion_datetime IS NOT NULL
        AND ${DONE_DATE_SQL} BETWEEN $1::date AND $2::date
    `, params)
  ]);

  const events = [
    ...planned.rows.map((r) => {
      const kind = r.follow_up_required ? 'FOLLOW_UP' : 'NEXT_MAINTENANCE';
      const overdue = kind === 'FOLLOW_UP' && r.follow_up_status === 'PENDIENTE' && r.date < today;
      return { ...r, key: `plan-${r.service_id}`, kind, overdue };
    }),
    ...scheduled.rows.map((r) => ({ ...r, key: `sched-${r.schedule_id}`, kind: 'SCHEDULED', overdue: r.date < today && r.schedule_status !== 'EN_PROCESO' })),
    ...done.rows.map((r) => ({ ...r, key: `done-${r.service_id}`, kind: 'DONE', overdue: false }))
  ].sort((a, b) => (a.date === b.date ? (a.time_from || '').localeCompare(b.time_from || '') : a.date.localeCompare(b.date)));

  return { from, to, today, events };
};

module.exports = {
  MaintenanceError,
  getCalendar,
  PHOTO_LABELS,
  UPLOAD_SLOTS,
  // Configuración
  getConfig,
  getSettings,
  updateSettings,
  getTypes,
  createType,
  updateType,
  reorderTypes,
  deleteType,
  // Repartidor
  getTechnicianForm,
  saveServicePhoto,
  completeTechnicalService,
  validateCompletion,
  // Gerencia / Base
  listServices,
  getServiceDetail,
  getCustomerEquipment,
  resolveFollowUp,
  getReports
};
