const pool = require('../config/db');

// ============================================================
// CUSTOMER SERVICE MODEL - Horario de atención y canales de contacto
// (WhatsApp / Llamada) configurables por el GERENTE.
//
// - Tabla de una sola fila (id = 1) con el horario semanal en JSONB.
// - Lectura pública: el portal del cliente la usa para mostrar
//   "Estamos atendiendo" / "Fuera de horario de atención" y para
//   ofrecer "Programar pedido".
// - Todas las horas se interpretan en America/Lima (UTC-5, sin horario
//   de verano), igual que utils/dateUtils.js.
// ============================================================

const LIMA_UTC_OFFSET_HOURS = -5;
const DAY_MS = 24 * 60 * 60 * 1000;

// Reglas fijas de programación de pedidos
const SLOT_MINUTES = 30;       // Intervalo entre horas ofrecidas al cliente
const MIN_LEAD_MINUTES = 30;   // Anticipación mínima ofrecida en el portal
const DEFAULT_MAX_DAYS_AHEAD = 7;
const MAX_DAYS_AHEAD_LIMIT = 30;

// 0 = Domingo ... 6 = Sábado (convención de Date#getDay)
const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const DAY_NAMES_PLURAL = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];

const DEFAULT_SCHEDULE = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
  day,
  is_open: true,
  open_time: '07:00',
  close_time: '21:00'
}));

const DEFAULTS = {
  phone_number: '990242448',
  whatsapp_number: '990242448',
  whatsapp_message: 'Hola Aló Ganagas, quisiera hacer un pedido.',
  max_days_ahead: DEFAULT_MAX_DAYS_AHEAD
};

// Catálogo del portal: categorías (tipos de producto) en el orden que define el GERENTE.
// El subtítulo vacío se completa en el portal con los datos reales de los productos.
const CATALOG_CATEGORIES = {
  BALON_GAS: { title: 'Gas GLP', subtitle: '' },
  BIDON_AGUA: { title: 'Agua de botellón', subtitle: '' },
  ACCESORIO: { title: 'Accesorios de cocina', subtitle: '' },
  LIMPIEZA_HOGAR: { title: 'Limpieza del hogar', subtitle: '' }
};
const CATALOG_TYPES = Object.keys(CATALOG_CATEGORIES);
const CATALOG_TITLE_MAX = 40;
const CATALOG_SUBTITLE_MAX = 80;
const DEFAULT_DELIVERY_ETA = { min: 30, max: 60 };
const DELIVERY_ETA_LIMIT = 600; // minutos

const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SCHEDULED_REGEX = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

// ------------------------------------------------------------
// Utilidades de tiempo (Lima)
// ------------------------------------------------------------

const timeToMinutes = (time) => {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + m;
};

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * "Ahora" en Lima expresado con getters UTC (no depende de la zona del servidor).
 */
const getLimaParts = (date = new Date()) => {
  const lima = new Date(date.getTime() + LIMA_UTC_OFFSET_HOURS * 60 * 60 * 1000);
  return {
    dateStr: `${lima.getUTCFullYear()}-${pad2(lima.getUTCMonth() + 1)}-${pad2(lima.getUTCDate())}`,
    day: lima.getUTCDay(),
    minutes: lima.getUTCHours() * 60 + lima.getUTCMinutes()
  };
};

/**
 * Convierte fecha + minutos locales de Lima a Date (UTC real).
 */
const limaLocalToDate = (dateStr, minutes) => {
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d, 0, minutes) - LIMA_UTC_OFFSET_HOURS * 60 * 60 * 1000);
};

const addDaysToDateStr = (dateStr, days) => {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d) + days * DAY_MS);
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
};

const dayOfDateStr = (dateStr) => {
  const [y, mo, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
};

// ------------------------------------------------------------
// Normalización / validación del horario
// ------------------------------------------------------------

/**
 * Devuelve siempre los 7 días ordenados (0..6) con valores válidos.
 */
const normalizeSchedule = (schedule) => {
  const byDay = new Map();
  if (Array.isArray(schedule)) {
    schedule.forEach((item) => {
      const day = Number(item?.day);
      if (Number.isInteger(day) && day >= 0 && day <= 6) byDay.set(day, item);
    });
  }
  return DEFAULT_SCHEDULE.map((def) => {
    const item = byDay.get(def.day) || def;
    return {
      day: def.day,
      is_open: Boolean(item.is_open),
      open_time: TIME_REGEX.test(item.open_time || '') ? item.open_time : def.open_time,
      close_time: TIME_REGEX.test(item.close_time || '') ? item.close_time : def.close_time
    };
  });
};

/**
 * Valida el horario recibido del panel GERENTE.
 * @returns {string|null} mensaje de error o null si es válido
 */
const validateSchedule = (schedule) => {
  if (!Array.isArray(schedule) || schedule.length !== 7) {
    return 'El horario debe incluir los 7 días de la semana';
  }
  const seen = new Set();
  for (const item of schedule) {
    const day = Number(item?.day);
    if (!Number.isInteger(day) || day < 0 || day > 6 || seen.has(day)) {
      return 'El horario contiene días inválidos o repetidos';
    }
    seen.add(day);
    if (!item.is_open) continue;
    if (!TIME_REGEX.test(item.open_time || '') || !TIME_REGEX.test(item.close_time || '')) {
      return `${DAY_NAMES[day]}: ingresa la hora de apertura y de cierre (HH:MM)`;
    }
    if (timeToMinutes(item.close_time) <= timeToMinutes(item.open_time)) {
      return `${DAY_NAMES[day]}: la hora de cierre debe ser posterior a la de apertura`;
    }
  }
  return null;
};

/**
 * Devuelve siempre las categorías conocidas una sola vez, en el orden guardado
 * (las que falten se agregan al final con sus valores por defecto).
 */
const normalizeCatalog = (catalog) => {
  const saved = Array.isArray(catalog?.categories) ? catalog.categories : [];
  const seen = new Set();
  const categories = [];
  saved.forEach((item) => {
    const type = String(item?.type || '');
    if (!CATALOG_CATEGORIES[type] || seen.has(type)) return;
    seen.add(type);
    const title = String(item.title ?? '').trim().slice(0, CATALOG_TITLE_MAX);
    categories.push({
      type,
      title: title || CATALOG_CATEGORIES[type].title,
      subtitle: String(item.subtitle ?? '').trim().slice(0, CATALOG_SUBTITLE_MAX),
      visible: item.visible !== false
    });
  });
  CATALOG_TYPES.forEach((type) => {
    if (!seen.has(type)) categories.push({ type, ...CATALOG_CATEGORIES[type], visible: true });
  });
  return { categories };
};

/**
 * Valida el catálogo recibido del panel GERENTE.
 * @returns {string|null}
 */
const validateCatalog = (catalog) => {
  if (!catalog || !Array.isArray(catalog.categories)) return 'Indica el orden de las categorías del catálogo';
  const types = catalog.categories.map((c) => c?.type);
  if (types.length !== CATALOG_TYPES.length || CATALOG_TYPES.some((t) => !types.includes(t))) {
    return 'El catálogo debe incluir cada categoría una sola vez';
  }
  if (!catalog.categories.some((c) => c.visible !== false)) {
    return 'Deja al menos una categoría visible para los clientes';
  }
  for (const c of catalog.categories) {
    if (!String(c.title || '').trim()) return 'Cada categoría necesita un título';
    if (String(c.title).trim().length > CATALOG_TITLE_MAX) return `El título no debe exceder ${CATALOG_TITLE_MAX} caracteres`;
    if (String(c.subtitle || '').trim().length > CATALOG_SUBTITLE_MAX) {
      return `La descripción no debe exceder ${CATALOG_SUBTITLE_MAX} caracteres`;
    }
  }
  return null;
};

/**
 * Valida el tiempo estimado de entrega "lo antes posible" (minutos).
 * @returns {string|null}
 */
const validateDeliveryEta = (min, max) => {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > DELIVERY_ETA_LIMIT) {
    return `El tiempo estimado debe estar entre 1 y ${DELIVERY_ETA_LIMIT} minutos`;
  }
  if (min > max) return 'El tiempo mínimo no puede ser mayor que el máximo';
  return null;
};

const sanitizePhone = (value) => String(value || '').replace(/\D/g, '');

/**
 * Teléfono válido: 9 dígitos (celular Perú), fijo de 6-8 dígitos o
 * número internacional con código de país (hasta 15 dígitos).
 */
const isValidPhone = (digits) => digits.length >= 6 && digits.length <= 15;

// ------------------------------------------------------------
// Estado de atención
// ------------------------------------------------------------

const getDaySchedule = (schedule, day) => schedule.find((d) => d.day === day);

/**
 * Próxima apertura a partir de "ahora" (Lima). Busca hasta 7 días.
 */
const getNextOpening = (schedule, limaNow) => {
  for (let offset = 0; offset <= 7; offset++) {
    const dateStr = addDaysToDateStr(limaNow.dateStr, offset);
    const conf = getDaySchedule(schedule, dayOfDateStr(dateStr));
    if (!conf || !conf.is_open) continue;
    const openMin = timeToMinutes(conf.open_time);
    if (offset === 0 && openMin <= limaNow.minutes) continue;
    return { date: dateStr, day: conf.day, time: conf.open_time, days_from_today: offset };
  }
  return null;
};

const computeStatus = (schedule, date = new Date()) => {
  const limaNow = getLimaParts(date);
  const today = getDaySchedule(schedule, limaNow.day);
  const isOpen = Boolean(
    today && today.is_open &&
    limaNow.minutes >= timeToMinutes(today.open_time) &&
    limaNow.minutes < timeToMinutes(today.close_time)
  );
  return {
    is_open: isOpen,
    today,
    next_open: isOpen ? null : getNextOpening(schedule, limaNow)
  };
};

/**
 * Valida la fecha/hora programada enviada por el cliente.
 * @param {string} scheduledLocal "YYYY-MM-DDTHH:MM" en hora de Lima
 * @returns {{ ok: true, date: Date } | { ok: false, message: string }}
 */
const validateScheduledAt = (settings, scheduledLocal, now = new Date()) => {
  const match = SCHEDULED_REGEX.exec(String(scheduledLocal || ''));
  if (!match) {
    return { ok: false, message: 'La fecha y hora programadas no son válidas' };
  }
  const dateStr = `${match[1]}-${match[2]}-${match[3]}`;
  const minutes = Number(match[4]) * 60 + Number(match[5]);
  const scheduledDate = limaLocalToDate(dateStr, minutes);

  if (Number.isNaN(scheduledDate.getTime()) || addDaysToDateStr(dateStr, 0) !== dateStr) {
    return { ok: false, message: 'La fecha programada no es válida' };
  }

  if (scheduledDate.getTime() <= now.getTime()) {
    return { ok: false, message: 'La hora elegida ya pasó. Elige otra hora para tu pedido.' };
  }

  const limaNow = getLimaParts(now);
  const lastDate = addDaysToDateStr(limaNow.dateStr, settings.max_days_ahead);
  if (dateStr > lastDate) {
    return {
      ok: false,
      message: `Solo puedes programar pedidos hasta ${settings.max_days_ahead} día(s) de anticipación`
    };
  }

  const conf = getDaySchedule(settings.schedule, dayOfDateStr(dateStr));
  if (!conf || !conf.is_open) {
    return { ok: false, message: `No atendemos los ${DAY_NAMES_PLURAL[dayOfDateStr(dateStr)]}. Elige otro día.` };
  }
  if (minutes < timeToMinutes(conf.open_time) || minutes >= timeToMinutes(conf.close_time)) {
    return {
      ok: false,
      message: `Ese día atendemos de ${conf.open_time} a ${conf.close_time}. Elige una hora dentro del horario.`
    };
  }

  return { ok: true, date: scheduledDate };
};

// ------------------------------------------------------------
// Persistencia
// ------------------------------------------------------------

/**
 * Crea la tabla de configuración y la columna orders.scheduled_at.
 * Idempotente: se ejecuta al arrancar el backend.
 */
const ensureSchema = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customer_service_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      schedule JSONB NOT NULL,
      phone_number VARCHAR(20) NOT NULL DEFAULT '',
      whatsapp_number VARCHAR(20) NOT NULL DEFAULT '',
      whatsapp_message VARCHAR(300) NOT NULL DEFAULT '',
      max_days_ahead INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_DAYS_AHEAD},
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      user_id_modification INTEGER
    )
  `);

  await pool.query(
    `INSERT INTO customer_service_settings
       (id, schedule, phone_number, whatsapp_number, whatsapp_message, max_days_ahead)
     VALUES (1, $1::jsonb, $2, $3, $4, $5)
     ON CONFLICT (id) DO NOTHING`,
    [
      JSON.stringify(DEFAULT_SCHEDULE),
      DEFAULTS.phone_number,
      DEFAULTS.whatsapp_number,
      DEFAULTS.whatsapp_message,
      DEFAULTS.max_days_ahead
    ]
  );

  // Catálogo del portal (orden y textos de categorías) y tiempo estimado de entrega
  await pool.query('ALTER TABLE customer_service_settings ADD COLUMN IF NOT EXISTS catalog_settings JSONB');
  await pool.query(
    `ALTER TABLE customer_service_settings
       ADD COLUMN IF NOT EXISTS delivery_eta_min INTEGER NOT NULL DEFAULT ${DEFAULT_DELIVERY_ETA.min}`
  );
  await pool.query(
    `ALTER TABLE customer_service_settings
       ADD COLUMN IF NOT EXISTS delivery_eta_max INTEGER NOT NULL DEFAULT ${DEFAULT_DELIVERY_ETA.max}`
  );

  // Pedidos programados por el cliente (NULL = entrega lo antes posible)
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ NULL');
  await pool.query(
    'CREATE INDEX IF NOT EXISTS idx_orders_scheduled_at ON orders (scheduled_at) WHERE scheduled_at IS NOT NULL'
  );
};

const mapRow = (row) => ({
  schedule: normalizeSchedule(row?.schedule),
  phone_number: row?.phone_number ?? DEFAULTS.phone_number,
  whatsapp_number: row?.whatsapp_number ?? DEFAULTS.whatsapp_number,
  whatsapp_message: row?.whatsapp_message ?? DEFAULTS.whatsapp_message,
  max_days_ahead: Number(row?.max_days_ahead) || DEFAULTS.max_days_ahead,
  catalog: normalizeCatalog(row?.catalog_settings),
  delivery_eta: {
    min: Number(row?.delivery_eta_min) || DEFAULT_DELIVERY_ETA.min,
    max: Number(row?.delivery_eta_max) || DEFAULT_DELIVERY_ETA.max
  },
  updated_at: row?.updated_at || null
});

const SETTINGS_COLUMNS = `schedule, phone_number, whatsapp_number, whatsapp_message, max_days_ahead,
  catalog_settings, delivery_eta_min, delivery_eta_max, updated_at`;

const getSettings = async () => {
  const result = await pool.query(
    `SELECT ${SETTINGS_COLUMNS} FROM customer_service_settings WHERE id = 1`
  );
  return mapRow(result.rows[0]);
};

const updateSettings = async (data, userId) => {
  const result = await pool.query(
    `INSERT INTO customer_service_settings
       (id, schedule, phone_number, whatsapp_number, whatsapp_message, max_days_ahead,
        catalog_settings, delivery_eta_min, delivery_eta_max, updated_at, user_id_modification)
     VALUES (1, $1::jsonb, $2, $3, $4, $5, $6::jsonb, $7, $8, NOW(), $9)
     ON CONFLICT (id) DO UPDATE
       SET schedule = EXCLUDED.schedule,
           phone_number = EXCLUDED.phone_number,
           whatsapp_number = EXCLUDED.whatsapp_number,
           whatsapp_message = EXCLUDED.whatsapp_message,
           max_days_ahead = EXCLUDED.max_days_ahead,
           catalog_settings = EXCLUDED.catalog_settings,
           delivery_eta_min = EXCLUDED.delivery_eta_min,
           delivery_eta_max = EXCLUDED.delivery_eta_max,
           updated_at = NOW(),
           user_id_modification = EXCLUDED.user_id_modification
     RETURNING ${SETTINGS_COLUMNS}`,
    [
      JSON.stringify(normalizeSchedule(data.schedule)),
      data.phone_number,
      data.whatsapp_number,
      data.whatsapp_message,
      data.max_days_ahead,
      JSON.stringify(normalizeCatalog(data.catalog)),
      data.delivery_eta?.min ?? DEFAULT_DELIVERY_ETA.min,
      data.delivery_eta?.max ?? DEFAULT_DELIVERY_ETA.max,
      userId || null
    ]
  );
  return mapRow(result.rows[0]);
};

/**
 * Respuesta pública: configuración + estado actual + reglas de programación.
 */
const buildPublicPayload = (settings, now = new Date()) => ({
  ...settings,
  status: computeStatus(settings.schedule, now),
  scheduling: {
    max_days_ahead: settings.max_days_ahead,
    slot_minutes: SLOT_MINUTES,
    min_lead_minutes: MIN_LEAD_MINUTES
  },
  timezone: 'America/Lima',
  server_time: now.toISOString()
});

/**
 * Texto corto en español para notificaciones: "sáb 29/11 08:30".
 */
const formatScheduledShort = (date) => {
  const shortDays = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const lima = new Date(new Date(date).getTime() + LIMA_UTC_OFFSET_HOURS * 60 * 60 * 1000);
  return `${shortDays[lima.getUTCDay()]} ${pad2(lima.getUTCDate())}/${pad2(lima.getUTCMonth() + 1)} ` +
    `${pad2(lima.getUTCHours())}:${pad2(lima.getUTCMinutes())}`;
};

module.exports = {
  DAY_NAMES,
  MAX_DAYS_AHEAD_LIMIT,
  CATALOG_TYPES,
  normalizeCatalog,
  validateCatalog,
  validateDeliveryEta,
  ensureSchema,
  getSettings,
  updateSettings,
  validateSchedule,
  validateScheduledAt,
  sanitizePhone,
  isValidPhone,
  computeStatus,
  buildPublicPayload,
  formatScheduledShort
};
