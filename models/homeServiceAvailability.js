const {
  pool,
  HomeServiceError,
  KIND_CODES,
  kindLabel,
  kindNoun,
  WORKER_BUSY_STATUSES,
  WORKER_ON_SITE_STATUSES,
  cleanText,
  toInt,
  limaToday,
  isValidDate,
  timeToMinutes,
  formatMinutes,
  formatDateEs,
  toDateString
} = require('./homeServiceShared');

// ============================================================
// SERVICIOS A DOMICILIO - Repartidores habilitados y disponibilidad
//
// - Habilitación (home_service_workers): solo el GERENTE decide quién puede atender
//   mantenimientos/reparaciones, lavados y quién puede cobrar.
// - Agenda del día de cada repartidor: servicios asignados, mantenimientos programados
//   (módulo Mantenimiento) y pedidos de gas/agua programados a su nombre.
// - Cruce de horarios: un servicio no se puede aceptar si su horario (más el tiempo de
//   traslado configurado) se cruza con otro trabajo programado.
// ============================================================

const SKILL_COLUMN = { MANTENIMIENTO_REPARACION: 'can_maintenance', LAVADO_COCINA: 'can_cleaning' };
// Tiempo que bloquea un pedido programado en la agenda del repartidor
const DELIVERY_BLOCK_MINUTES = 45;
const OPEN_ORDER_STATUSES = ['PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO'];
const CLOSED_SCHEDULE_STATUSES = ['COMPLETADO', 'CANCELADO', 'CANCELADA'];

// ------------------------------------------------------------
// Ventanas de tiempo
// ------------------------------------------------------------

/**
 * Ventana del servicio en minutos del día: { date, start, end, exact }.
 * Con hora exacta: [hora, hora + duración]. Sin hora: el horario (Mañana/Tarde) con su
 * inicio y fin configurados. Si no hay forma de saberlo: start/end = null (todo el día).
 */
const serviceWindow = (row, settings) => {
  const date = toDateString(row.scheduled_date) || toDateString(row.preferred_date);
  if (!date) return null;
  const duration = Number(row.estimated_minutes) || settings?.durations?.[row.service_kind] || 120;
  const time = row.scheduled_time ? timeToMinutes(row.scheduled_time) : null;
  if (time !== null) return { date, start: time, end: time + duration, exact: true };
  const slotCode = row.scheduled_slot || row.preferred_slot;
  const slot = (settings?.time_slots || []).find((s) => s.code === slotCode);
  const start = timeToMinutes(slot?.start);
  const end = timeToMinutes(slot?.end);
  if (start !== null && end !== null && end > start) return { date, start, end, exact: false };
  return { date, start: null, end: null, exact: false };
};

const windowText = (w) => {
  if (!w) return 'Sin fecha';
  if (w.start === null) return `${formatDateEs(w.date)} · sin hora definida`;
  return `${formatDateEs(w.date)} · ${formatMinutes(w.start)} a ${formatMinutes(w.end)}`;
};

/** ¿Se cruzan? true = cruce seguro, 'POSIBLE' = alguna de las dos no tiene hora, false = no */
const overlaps = (a, b, buffer = 0) => {
  if (a.start === null || b.start === null) return 'POSIBLE';
  return a.start < b.end + buffer && b.start < a.end + buffer;
};

// ------------------------------------------------------------
// Habilitación
// ------------------------------------------------------------

const normalizeSkills = (row, userId) => ({
  user_id: userId,
  can_maintenance: row?.can_maintenance === true,
  can_cleaning: row?.can_cleaning === true,
  can_collect: row ? row.can_collect !== false : true,
  notes: row?.notes || null
});

const getWorkerSkills = async (userId, conn = pool) => {
  const { rows } = await conn.query('SELECT * FROM home_service_workers WHERE user_id = $1', [userId]);
  return normalizeSkills(rows[0], userId);
};

const isEnabledFor = (skills, kind) => Boolean(skills?.[SKILL_COLUMN[kind]]);

/** Repartidor activo; con `kind` exige que esté habilitado para ese tipo de servicio */
const requireWorker = async (conn, workerId, kind = null) => {
  const { rows } = await conn.query(`
    SELECT u.id, u.full_name, hw.can_maintenance, hw.can_cleaning, hw.can_collect
    FROM users u
    JOIN roles ro ON ro.id = u.role_id
    LEFT JOIN home_service_workers hw ON hw.user_id = u.id
    WHERE u.id = $1 AND u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR'
  `, [workerId]);
  if (!rows[0]) throw new HomeServiceError('Selecciona un repartidor activo');
  const worker = rows[0];
  if (kind && !isEnabledFor(worker, kind)) {
    throw new HomeServiceError(
      `${worker.full_name} no está habilitado para ${kindNoun(kind)}. Gerencia lo habilita en Configuración › Servicios.`,
      409,
      'WORKER_NOT_ENABLED'
    );
  }
  return worker;
};

/** Lista de repartidores con su habilitación (Configuración del GERENTE) */
const listTechnicians = async () => {
  const { rows } = await pool.query(`
    SELECT u.id, u.full_name, u.phone,
           COALESCE(hw.can_maintenance, false) AS can_maintenance,
           COALESCE(hw.can_cleaning, false) AS can_cleaning,
           COALESCE(hw.can_collect, true) AS can_collect,
           hw.notes, hw.date_time_modification,
           (SELECT COUNT(*)::int FROM home_service_requests r WHERE r.worker_id = u.id AND r.status = 'FINALIZADO') AS finished_services
    FROM users u
    JOIN roles ro ON ro.id = u.role_id
    LEFT JOIN home_service_workers hw ON hw.user_id = u.id
    WHERE u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR'
    ORDER BY u.full_name ASC
  `);
  return rows;
};

const updateTechnician = async (userId, payload, actorId) => {
  await requireWorker(pool, userId);
  const current = await getWorkerSkills(userId);
  const next = {
    can_maintenance: payload.can_maintenance === undefined ? current.can_maintenance : payload.can_maintenance === true,
    can_cleaning: payload.can_cleaning === undefined ? current.can_cleaning : payload.can_cleaning === true,
    can_collect: payload.can_collect === undefined ? current.can_collect : payload.can_collect === true,
    notes: payload.notes === undefined ? current.notes : (cleanText(payload.notes, 200) || null)
  };
  await pool.query(`
    INSERT INTO home_service_workers (user_id, can_maintenance, can_cleaning, can_collect, notes, user_id_modification, date_time_modification)
    VALUES ($1, $2, $3, $4, $5, $6, NOW())
    ON CONFLICT (user_id) DO UPDATE
    SET can_maintenance = EXCLUDED.can_maintenance, can_cleaning = EXCLUDED.can_cleaning,
        can_collect = EXCLUDED.can_collect, notes = EXCLUDED.notes,
        user_id_modification = EXCLUDED.user_id_modification, date_time_modification = NOW()
  `, [userId, next.can_maintenance, next.can_cleaning, next.can_collect, next.notes, actorId]);
  return { ...next, user_id: userId };
};

/** IDs de los repartidores habilitados para un tipo de servicio (avisos de servicios publicados) */
const enabledWorkerIds = async (kind) => {
  const column = SKILL_COLUMN[kind];
  if (!column) return [];
  const { rows } = await pool.query(`
    SELECT u.id FROM users u
    JOIN roles ro ON ro.id = u.role_id
    JOIN home_service_workers hw ON hw.user_id = u.id
    WHERE u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR' AND hw.${column} = true
  `);
  return rows.map((r) => r.id);
};

// ------------------------------------------------------------
// Agenda del día
// ------------------------------------------------------------

/**
 * Trabajos de uno o varios repartidores en una fecha: servicios a domicilio,
 * mantenimientos programados y pedidos programados. Cada uno con su ventana.
 */
const getAgenda = async (conn, workerIds, date, settings, { excludeRequestId = null } = {}) => {
  const ids = (Array.isArray(workerIds) ? workerIds : [workerIds]).filter(Boolean);
  if (!ids.length || !isValidDate(date)) return new Map();

  const [services, schedules, orders] = await Promise.all([
    conn.query(`
      SELECT r.id, r.code, r.service_kind, r.status, r.worker_id,
             to_char(r.scheduled_date, 'YYYY-MM-DD') AS scheduled_date,
             to_char(r.preferred_date, 'YYYY-MM-DD') AS preferred_date,
             to_char(r.scheduled_time, 'HH24:MI') AS scheduled_time,
             r.scheduled_slot, r.preferred_slot, r.estimated_minutes,
             COALESCE(r.service_zone, r.district) AS zone
      FROM home_service_requests r
      WHERE r.worker_id = ANY($1::int[])
        AND r.status = ANY($2::varchar[])
        AND COALESCE(r.scheduled_date, r.preferred_date) = $3::date
        AND ($4::int IS NULL OR r.id <> $4::int)
    `, [ids, WORKER_BUSY_STATUSES, date, excludeRequestId]),
    conn.query(`
      SELECT ms.id, ms.schedule_number, ms.status, ms.technician_id AS worker_id,
             to_char(ms.scheduled_time_from, 'HH24:MI') AS time_from,
             to_char(ms.scheduled_time_to, 'HH24:MI') AS time_to,
             ms.district
      FROM maintenance_schedules ms
      WHERE ms.technician_id = ANY($1::int[])
        AND ms.scheduled_date = $2::date
        AND COALESCE(ms.status, '') <> ALL($3::varchar[])
    `, [ids, date, CLOSED_SCHEDULE_STATUSES]),
    conn.query(`
      SELECT o.id, o.order_number, o.order_status::text AS order_status, o.deliverer_id AS worker_id,
             to_char(o.scheduled_at AT TIME ZONE 'America/Lima', 'HH24:MI') AS time_at
      FROM orders o
      WHERE o.deliverer_id = ANY($1::int[])
        AND o.status = 1
        AND o.scheduled_at IS NOT NULL
        AND (o.scheduled_at AT TIME ZONE 'America/Lima')::date = $2::date
        AND o.order_status::text = ANY($3::varchar[])
    `, [ids, date, OPEN_ORDER_STATUSES])
  ]);

  const agenda = new Map(ids.map((id) => [id, []]));
  for (const s of services.rows) {
    const w = serviceWindow(s, settings);
    agenda.get(s.worker_id)?.push({
      type: 'SERVICIO',
      id: s.id,
      code: s.code,
      label: `${kindLabel(s.service_kind)} ${s.code}`,
      status: s.status,
      zone: s.zone,
      start: w?.start ?? null,
      end: w?.end ?? null
    });
  }
  for (const m of schedules.rows) {
    const start = timeToMinutes(m.time_from);
    const endRaw = timeToMinutes(m.time_to);
    agenda.get(m.worker_id)?.push({
      type: 'MANTENIMIENTO',
      id: m.id,
      code: m.schedule_number,
      label: `Mantenimiento programado ${m.schedule_number}`,
      status: m.status,
      zone: m.district,
      start,
      end: start === null ? null : (endRaw !== null && endRaw > start ? endRaw : start + 120)
    });
  }
  for (const o of orders.rows) {
    const start = timeToMinutes(o.time_at);
    agenda.get(o.worker_id)?.push({
      type: 'PEDIDO',
      id: o.id,
      code: o.order_number,
      label: `Pedido programado ${o.order_number}`,
      status: o.order_status,
      start,
      end: start === null ? null : start + DELIVERY_BLOCK_MINUTES
    });
  }
  for (const list of agenda.values()) {
    list.sort((a, b) => (a.start ?? 9999) - (b.start ?? 9999));
    for (const item of list) item.when = item.start === null ? 'Sin hora definida' : `${formatMinutes(item.start)} – ${formatMinutes(item.end)}`;
  }
  return agenda;
};

/** Cruces de una ventana contra la agenda: { hard: [...], soft: [...] } */
const conflictsFor = (window, agendaItems, buffer) => {
  const hard = [];
  const soft = [];
  if (!window) return { hard, soft };
  for (const item of agendaItems || []) {
    const result = overlaps(window, item, buffer);
    if (result === true) hard.push(item);
    else if (result === 'POSIBLE') soft.push(item);
  }
  return { hard, soft };
};

const conflictMessage = (workerName, hard) => {
  const first = hard[0];
  const more = hard.length > 1 ? ` y ${hard.length - 1} trabajo(s) más` : '';
  return `${workerName ? `${workerName} tiene` : 'Tienes'} otro trabajo en ese horario: ${first.label} (${first.when})${more}.`;
};

/**
 * Verifica que el repartidor no tenga trabajos que se crucen con el servicio.
 * Lanza 409 SCHEDULE_CONFLICT con el detalle; devuelve los cruces "posibles" (sin hora).
 */
const assertNoConflicts = async (conn, { workerId, workerName = null, request, settings, force = false }) => {
  const window = serviceWindow(request, settings);
  if (!window) return { soft: [] };
  const agenda = await getAgenda(conn, [workerId], window.date, settings, { excludeRequestId: request.id || null });
  const { hard, soft } = conflictsFor(window, agenda.get(workerId), settings.travel_buffer_minutes || 0);
  if (hard.length && !force) {
    throw new HomeServiceError(conflictMessage(workerName, hard), 409, 'SCHEDULE_CONFLICT', { conflicts: hard, window: windowText(window) });
  }
  return { hard, soft };
};

// ------------------------------------------------------------
// Disponibilidad para Gerencia / Base
// ------------------------------------------------------------

/**
 * Repartidores con habilitación, caja, situación actual y agenda del día. Con hora (time)
 * calcula si están libres para esa ventana; con kind marca a los no habilitados.
 */
const listAvailability = async (query = {}, settings) => {
  const date = isValidDate(query.date) ? query.date : limaToday();
  const kind = KIND_CODES.includes(query.kind) ? query.kind : null;
  const time = typeof query.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(query.time) ? query.time : null;
  const minutes = toInt(query.minutes) || (kind ? settings.durations[kind] : 120);
  const excludeRequestId = toInt(query.exclude_request_id);

  const { rows: workers } = await pool.query(`
    SELECT u.id, u.full_name, u.phone,
           COALESCE(hw.can_maintenance, false) AS can_maintenance,
           COALESCE(hw.can_cleaning, false) AS can_cleaning,
           COALESCE(hw.can_collect, true) AS can_collect,
           EXISTS (
             SELECT 1 FROM cash_registers cr
             WHERE cr.user_id = u.id AND cr.register_status = 'ABIERTA' AND cr.status = 'active'
           ) AS has_open_register,
           (SELECT COUNT(*)::int FROM home_service_requests r
             WHERE r.worker_id = u.id AND r.status = ANY($1::varchar[])) AS active_services,
           (SELECT r.code FROM home_service_requests r
             WHERE r.worker_id = u.id AND r.status = ANY($2::varchar[])
             ORDER BY r.started_at DESC NULLS LAST, r.id DESC LIMIT 1) AS on_site_code,
           (SELECT COUNT(*)::int FROM orders o
             WHERE o.deliverer_id = u.id AND o.status = 1 AND o.order_status = 'EN_CAMINO') AS deliveries_on_the_way
    FROM users u
    JOIN roles ro ON ro.id = u.role_id
    LEFT JOIN home_service_workers hw ON hw.user_id = u.id
    WHERE u.status = 'active' AND UPPER(ro.code) = 'REPARTIDOR'
    ORDER BY u.full_name ASC
  `, [WORKER_BUSY_STATUSES, WORKER_ON_SITE_STATUSES]);

  const agenda = await getAgenda(pool, workers.map((w) => w.id), date, settings, { excludeRequestId });
  const window = time ? { date, start: timeToMinutes(time), end: timeToMinutes(time) + minutes, exact: true } : null;
  const buffer = settings.travel_buffer_minutes || 0;

  const data = workers.map((w) => {
    const items = agenda.get(w.id) || [];
    const enabled = kind ? isEnabledFor(w, kind) : (w.can_maintenance || w.can_cleaning);
    let now = 'DISPONIBLE';
    if (w.on_site_code) now = 'EN_SERVICIO';
    else if (w.deliveries_on_the_way > 0) now = 'EN_REPARTO';
    let slot = null;
    let conflicts = [];
    if (window) {
      const { hard, soft } = conflictsFor(window, items, buffer);
      conflicts = hard.length ? hard : soft;
      slot = hard.length ? 'OCUPADO' : (soft.length ? 'POSIBLE_CRUCE' : 'LIBRE');
    }
    return {
      ...w,
      enabled,
      now_status: now,
      agenda: items,
      services_today: items.filter((i) => i.type === 'SERVICIO').length,
      slot_status: slot,
      conflicts
    };
  });

  return {
    date,
    time,
    minutes,
    kind,
    window: window ? windowText(window) : null,
    workers: data
  };
};

module.exports = {
  SKILL_COLUMN,
  serviceWindow,
  windowText,
  getWorkerSkills,
  isEnabledFor,
  requireWorker,
  listTechnicians,
  updateTechnician,
  enabledWorkerIds,
  getAgenda,
  conflictsFor,
  assertNoConflicts,
  listAvailability
};
