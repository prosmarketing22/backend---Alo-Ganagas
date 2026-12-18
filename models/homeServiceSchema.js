const pool = require('../config/db');
const { STATUSES, DEFAULT_DURATIONS, DEFAULT_APPROVAL_RULES } = require('./homeServiceShared');

// ============================================================
// SERVICIOS A DOMICILIO (Lavado de Cocina) - Migración automática (aditiva)
//
// - home_service_settings  Fila única (id = 1) que administra el GERENTE:
//                          tipos de cocina, tipos de limpieza, tarifas
//                          (cocina × limpieza; vacío = por cotizar), horarios
//                          y fechas permitidas.
// - home_service_requests  Cada solicitud del cliente con su código propio
//                          (LC-00001), datos de la cocina, dirección, fecha y
//                          horario deseados, precio, programación, trabajador,
//                          fotos del antes/después, materiales y costos.
// - home_service_events    Historial de cada solicitud (cambios de estado,
//                          precio, programación, pagos) para el seguimiento.
// - home_service_payments  Pagos recibidos. Si entran a una caja, quedan
//                          vinculados a ella (cash_register_id) y suman a su
//                          saldo esperado.
//
// No modifica ninguna tabla existente: pedidos, mantenimiento y cajas siguen
// igual. El servicio es nuevo y se amplía con service_kind.
//
// Ampliación 2026-12-16 (Gestión completa de servicios, 2.png):
// - service_kind MANTENIMIENTO_REPARACION (código MR-) además de LAVADO_COCINA (LC-).
// - Servicios generados por Gerencia/Base (origin OFICINA), publicados para que un
//   repartidor habilitado los acepte desde su App, o asignados directamente.
// - Estado EN_DOMICILIO («Llegué al domicilio») y fecha/hora de cada paso.
// - home_service_workers: repartidores habilitados por tipo de servicio y para cobrar.
// - home_service_items: productos e insumos (del inventario con SALIDA de almacén,
//   o comprados afuera) con aprobación de Gerencia/Base.
// - Mano de obra (técnico, ayudante, horas) con tarifas que define el GERENTE.
// - inventory_movements.home_service_request_id: trazabilidad de cada salida.
// ============================================================

// Catálogos iniciales. Las tarifas empiezan vacías (= por cotizar) para no
// mostrar al cliente un precio que Gerencia todavía no definió.
const DEFAULT_KITCHEN_TYPES = [
  { code: 'HORNILLAS_2', label: 'Cocina de 2 hornillas', active: true },
  { code: 'HORNILLAS_4', label: 'Cocina de 4 hornillas', active: true },
  { code: 'HORNILLAS_6', label: 'Cocina de 6 hornillas', active: true },
  { code: 'INDUSTRIAL', label: 'Cocina industrial', active: true },
  { code: 'OTRO', label: 'Otro tipo', active: true, needs_detail: true }
];

const DEFAULT_CLEANING_TYPES = [
  { code: 'BASICO', label: 'Lavado básico', description: 'Limpieza general.', active: true },
  { code: 'PROFUNDO', label: 'Lavado profundo', description: 'Elimina grasa acumulada y suciedad.', active: true },
  { code: 'ESPECIALIZADO', label: 'Limpieza especializada', description: 'Cocinas con mucha grasa o de alto uso.', active: true }
];

const DEFAULT_TIME_SLOTS = [
  { code: 'MANANA', label: 'Mañana', range: '8:00 a. m. – 12:00 m.', active: true },
  { code: 'TARDE', label: 'Tarde', range: '2:00 p. m. – 6:00 p. m.', active: true }
];


const DEFAULT_MAINTENANCE_TYPES = [
  { code: 'MANTENIMIENTO_PREVENTIVO', label: 'Mantenimiento preventivo', description: 'Limpieza de quemadores, ajuste y revisión de fugas.', price: null, active: true },
  { code: 'REPARACION', label: 'Reparación de cocina', description: 'Diagnóstico y reparación de fallas.', price: null, active: true },
  { code: 'CAMBIO_MANGUERA_VALVULA', label: 'Cambio de manguera o válvula', description: 'Reemplazo de manguera, regulador o válvula.', price: null, active: true },
  { code: 'INSTALACION', label: 'Instalación de cocina', description: 'Instalación y prueba de funcionamiento.', price: null, active: true }
];

// Inicio y fin numéricos de los horarios iniciales (para calcular cruces de agenda)
const DEFAULT_SLOT_TIMES = { MANANA: { start: '08:00', end: '12:00' }, TARDE: { start: '14:00', end: '18:00' } };

/**
 * Ampliación aditiva para la gestión completa de servicios. Idempotente: se ejecuta en
 * cada arranque dentro de la misma transacción de ensureSchema.
 */
const ensureServiceManagementSchema = async (client) => {
  // ---------- Configuración ----------
  await client.query(`
    ALTER TABLE home_service_settings
      ADD COLUMN IF NOT EXISTS maintenance_types JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS zones JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS labor_rates JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS durations JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS approval_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS travel_buffer_minutes INTEGER NOT NULL DEFAULT 30,
      ADD COLUMN IF NOT EXISTS items_warehouse_id INTEGER REFERENCES warehouses(id)
  `);
  await client.query(`
    UPDATE home_service_settings
    SET maintenance_types = CASE WHEN jsonb_array_length(maintenance_types) = 0 THEN $1::jsonb ELSE maintenance_types END,
        durations = CASE WHEN durations = '{}'::jsonb THEN $2::jsonb ELSE durations END,
        approval_rules = CASE WHEN approval_rules = '{}'::jsonb THEN $3::jsonb ELSE approval_rules END
    WHERE id = 1
  `, [JSON.stringify(DEFAULT_MAINTENANCE_TYPES), JSON.stringify(DEFAULT_DURATIONS), JSON.stringify(DEFAULT_APPROVAL_RULES)]);

  // Horarios: inicio/fin numéricos para los horarios que aún no los tienen
  const { rows: slotRows } = await client.query('SELECT time_slots FROM home_service_settings WHERE id = 1');
  const slots = Array.isArray(slotRows[0]?.time_slots) ? slotRows[0].time_slots : [];
  let slotsChanged = false;
  const patchedSlots = slots.map((slot) => {
    if (slot && !slot.start && !slot.end && DEFAULT_SLOT_TIMES[slot.code]) {
      slotsChanged = true;
      return { ...slot, ...DEFAULT_SLOT_TIMES[slot.code] };
    }
    return slot;
  });
  if (slotsChanged) {
    await client.query('UPDATE home_service_settings SET time_slots = $1::jsonb WHERE id = 1', [JSON.stringify(patchedSlots)]);
  }

  // ---------- Solicitudes ----------
  // Los campos propios del lavado dejan de ser obligatorios (no aplican a mantenimiento)
  for (const column of ['kitchen_type', 'kitchen_type_label', 'cleaning_type', 'cleaning_type_label', 'preferred_slot']) {
    await client.query(`ALTER TABLE home_service_requests ALTER COLUMN ${column} DROP NOT NULL`);
  }
  await client.query(`
    ALTER TABLE home_service_requests
      ADD COLUMN IF NOT EXISTS origin VARCHAR(10) NOT NULL DEFAULT 'APP',
      ADD COLUMN IF NOT EXISTS work_type VARCHAR(40),
      ADD COLUMN IF NOT EXISTS work_type_label VARCHAR(80),
      ADD COLUMN IF NOT EXISTS work_description TEXT,
      ADD COLUMN IF NOT EXISTS service_zone VARCHAR(80),
      ADD COLUMN IF NOT EXISTS estimated_minutes INTEGER CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 15 AND 720),
      ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS published_by INTEGER REFERENCES users(id),
      ADD COLUMN IF NOT EXISTS accepted_via VARCHAR(10),
      ADD COLUMN IF NOT EXISTS attention_confirmed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS work_done TEXT,
      ADD COLUMN IF NOT EXISTS helper_name VARCHAR(120),
      ADD COLUMN IF NOT EXISTS labor_hours NUMERIC(5, 2) CHECK (labor_hours IS NULL OR labor_hours >= 0),
      ADD COLUMN IF NOT EXISTS technician_labor_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (technician_labor_cost >= 0),
      ADD COLUMN IF NOT EXISTS helper_labor_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (helper_labor_cost >= 0),
      ADD COLUMN IF NOT EXISTS labor_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (labor_cost >= 0),
      ADD COLUMN IF NOT EXISTS labor_set_by_manager BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS return_count INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS last_return_reason VARCHAR(300),
      ADD COLUMN IF NOT EXISTS last_returned_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_returned_by INTEGER REFERENCES users(id)
  `);

  // Estado nuevo EN_DOMICILIO: se reemplaza el CHECK de estados si aún no lo incluye
  const { rows: checks } = await client.query(`
    SELECT conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint
    WHERE conrelid = 'home_service_requests'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%' AND pg_get_constraintdef(oid) ILIKE '%FINALIZADO%'
  `);
  if (!checks.some((c) => c.def.includes('EN_DOMICILIO'))) {
    for (const c of checks) {
      await client.query(`ALTER TABLE home_service_requests DROP CONSTRAINT IF EXISTS "${c.conname}"`);
    }
    await client.query(`
      ALTER TABLE home_service_requests ADD CONSTRAINT home_service_requests_status_check
      CHECK (status IN (${STATUSES.map((s) => `'${s}'`).join(', ')}))
    `);
  }
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_home_service_requests_available
    ON home_service_requests (scheduled_date) WHERE is_published AND worker_id IS NULL AND status = 'CONFIRMADO'
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_requests_kind ON home_service_requests (service_kind, status)');

  // ---------- Repartidores habilitados ----------
  await client.query(`
    CREATE TABLE IF NOT EXISTS home_service_workers (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      can_maintenance BOOLEAN NOT NULL DEFAULT false,
      can_cleaning BOOLEAN NOT NULL DEFAULT false,
      can_collect BOOLEAN NOT NULL DEFAULT true,
      notes VARCHAR(200),
      user_id_modification INTEGER REFERENCES users(id),
      date_time_modification TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // Quien ya atendió lavados queda habilitado para lavado (no cambia la operación actual)
  await client.query(`
    INSERT INTO home_service_workers (user_id, can_cleaning)
    SELECT DISTINCT r.worker_id, true
    FROM home_service_requests r
    WHERE r.worker_id IS NOT NULL AND r.service_kind = 'LAVADO_COCINA'
    ON CONFLICT (user_id) DO NOTHING
  `);

  // ---------- Productos e insumos del servicio ----------
  await client.query(`
    CREATE TABLE IF NOT EXISTS home_service_items (
      id SERIAL PRIMARY KEY,
      request_id INTEGER NOT NULL REFERENCES home_service_requests(id),
      source VARCHAR(12) NOT NULL CHECK (source IN ('INVENTARIO', 'EXTERNO')),
      product_id INTEGER REFERENCES products(id),
      name VARCHAR(120) NOT NULL,
      unit_name VARCHAR(40),
      quantity NUMERIC(12, 3) NOT NULL CHECK (quantity > 0),
      unit_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
      total_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
      warehouse_id INTEGER REFERENCES warehouses(id),
      inventory_movement_id INTEGER REFERENCES inventory_movements(id),
      reversal_movement_id INTEGER REFERENCES inventory_movements(id),
      approval_status VARCHAR(12) NOT NULL DEFAULT 'APROBADO' CHECK (approval_status IN ('PENDIENTE', 'APROBADO', 'RECHAZADO')),
      request_note VARCHAR(300),
      decision_note VARCHAR(300),
      decided_by INTEGER REFERENCES users(id),
      decided_at TIMESTAMPTZ,
      extra_charge NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (extra_charge >= 0),
      status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
      void_reason VARCHAR(300),
      voided_by INTEGER REFERENCES users(id),
      voided_at TIMESTAMPTZ,
      registered_role VARCHAR(20),
      user_id_registration INTEGER REFERENCES users(id),
      date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_items_request ON home_service_items (request_id, status)');
  await client.query(`CREATE INDEX IF NOT EXISTS idx_home_service_items_pending ON home_service_items (request_id) WHERE approval_status = 'PENDIENTE' AND status = 'active'`);

  // Trazabilidad de las salidas de almacén usadas en servicios
  await client.query('ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS home_service_request_id INTEGER REFERENCES home_service_requests(id)');

  // Materiales antiguos (lista libre en JSON) → insumos externos aprobados. materials_cost pasa
  // a ser la suma de los insumos aprobados (una sola fuente).
  const { rows: legacy } = await client.query(`
    SELECT r.id, r.materials, r.worker_id, r.finished_at
    FROM home_service_requests r
    WHERE jsonb_typeof(r.materials) = 'array' AND jsonb_array_length(r.materials) > 0
      AND NOT EXISTS (SELECT 1 FROM home_service_items i WHERE i.request_id = r.id)
  `);
  for (const row of legacy) {
    for (const material of row.materials) {
      const name = String(material?.name || '').trim().slice(0, 120);
      if (!name) continue;
      const qtyMatch = /(\d+(?:[.,]\d+)?)/.exec(String(material?.quantity || ''));
      const quantity = qtyMatch ? Math.max(0.001, Number(qtyMatch[1].replace(',', '.'))) : 1;
      const total = Math.max(0, Number(material?.cost) || 0);
      await client.query(`
        INSERT INTO home_service_items
          (request_id, source, name, quantity, unit_cost, total_cost, approval_status, request_note,
           registered_role, user_id_registration, date_time_registration)
        VALUES ($1, 'EXTERNO', $2, $3, ROUND($4::numeric / $3::numeric, 2), $4, 'APROBADO', $5, 'REPARTIDOR', $6, COALESCE($7, NOW()))
      `, [row.id, name, quantity, total, material?.quantity ? `Cantidad registrada: ${String(material.quantity).slice(0, 60)}` : null, row.worker_id, row.finished_at]);
    }
    await client.query(`
      UPDATE home_service_requests
      SET materials = '[]'::jsonb,
          materials_cost = COALESCE((SELECT SUM(total_cost) FROM home_service_items WHERE request_id = $1 AND status = 'active' AND approval_status = 'APROBADO'), 0)
      WHERE id = $1
    `, [row.id]);
  }
};

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query('CREATE SEQUENCE IF NOT EXISTS home_service_code_seq');

    await client.query(`
      CREATE TABLE IF NOT EXISTS home_service_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        is_enabled BOOLEAN NOT NULL DEFAULT true,
        kitchen_types JSONB NOT NULL DEFAULT '[]'::jsonb,
        cleaning_types JSONB NOT NULL DEFAULT '[]'::jsonb,
        rates JSONB NOT NULL DEFAULT '{}'::jsonb,
        time_slots JSONB NOT NULL DEFAULT '[]'::jsonb,
        min_days_ahead INTEGER NOT NULL DEFAULT 1 CHECK (min_days_ahead BETWEEN 0 AND 30),
        max_days_ahead INTEGER NOT NULL DEFAULT 60 CHECK (max_days_ahead BETWEEN 1 AND 180),
        price_note VARCHAR(300),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);

    await client.query(`
      INSERT INTO home_service_settings (id, kitchen_types, cleaning_types, rates, time_slots, price_note)
      VALUES (1, $1::jsonb, $2::jsonb, '{}'::jsonb, $3::jsonb, $4)
      ON CONFLICT (id) DO NOTHING
    `, [
      JSON.stringify(DEFAULT_KITCHEN_TYPES),
      JSON.stringify(DEFAULT_CLEANING_TYPES),
      JSON.stringify(DEFAULT_TIME_SLOTS),
      'El precio final se confirma al coordinar el servicio contigo.'
    ]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS home_service_requests (
        id SERIAL PRIMARY KEY,
        code VARCHAR(20) NOT NULL UNIQUE,
        service_kind VARCHAR(30) NOT NULL DEFAULT 'LAVADO_COCINA',
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        status VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE'
          CHECK (status IN (${STATUSES.map((s) => `'${s}'`).join(', ')})),

        kitchen_type VARCHAR(40) NOT NULL,
        kitchen_type_label VARCHAR(80) NOT NULL,
        kitchen_type_other VARCHAR(120),
        cleaning_type VARCHAR(40) NOT NULL,
        cleaning_type_label VARCHAR(80) NOT NULL,

        address VARCHAR(300) NOT NULL,
        district VARCHAR(100),
        reference VARCHAR(300),
        latitude NUMERIC(10, 7),
        longitude NUMERIC(10, 7),
        uses_registered_address BOOLEAN NOT NULL DEFAULT true,
        contact_phone VARCHAR(20),

        preferred_date DATE NOT NULL,
        preferred_slot VARCHAR(20) NOT NULL,
        preferred_slot_label VARCHAR(80),
        photo_path VARCHAR(500),
        notes TEXT,

        estimated_price NUMERIC(10, 2) CHECK (estimated_price IS NULL OR estimated_price >= 0),
        requires_quote BOOLEAN NOT NULL DEFAULT false,
        agreed_price NUMERIC(10, 2) CHECK (agreed_price IS NULL OR agreed_price >= 0),
        price_accepted_by_customer BOOLEAN NOT NULL DEFAULT false,
        price_accepted_at TIMESTAMPTZ,

        scheduled_date DATE,
        scheduled_slot VARCHAR(20),
        scheduled_slot_label VARCHAR(80),
        scheduled_time TIME,
        worker_id INTEGER REFERENCES users(id),
        assigned_by INTEGER REFERENCES users(id),
        assigned_at TIMESTAMPTZ,

        confirmed_at TIMESTAMPTZ,
        confirmed_by INTEGER REFERENCES users(id),
        on_the_way_at TIMESTAMPTZ,
        started_at TIMESTAMPTZ,
        finished_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancelled_by INTEGER REFERENCES users(id),
        cancel_reason VARCHAR(300),

        before_photos JSONB NOT NULL DEFAULT '[]'::jsonb,
        after_photos JSONB NOT NULL DEFAULT '[]'::jsonb,
        materials JSONB NOT NULL DEFAULT '[]'::jsonb,
        materials_cost NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (materials_cost >= 0),
        other_costs NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (other_costs >= 0),
        other_costs_note VARCHAR(200),
        worker_notes TEXT,
        staff_notes TEXT,
        amount_paid NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),

        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);

    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_requests_status ON home_service_requests (status, date_time_registration DESC)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_requests_customer ON home_service_requests (customer_id, date_time_registration DESC)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_requests_worker ON home_service_requests (worker_id, status)');

    await client.query(`
      CREATE TABLE IF NOT EXISTS home_service_events (
        id SERIAL PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES home_service_requests(id) ON DELETE CASCADE,
        event_type VARCHAR(30) NOT NULL,
        from_status VARCHAR(20),
        to_status VARCHAR(20),
        message VARCHAR(500),
        user_id INTEGER REFERENCES users(id),
        user_role VARCHAR(20),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_events_request ON home_service_events (request_id, created_at)');

    await client.query(`
      CREATE TABLE IF NOT EXISTS home_service_payments (
        id SERIAL PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES home_service_requests(id),
        amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
        payment_method VARCHAR(20) NOT NULL,
        cash_register_id INTEGER REFERENCES cash_registers(id),
        received_by INTEGER REFERENCES users(id),
        operation_number VARCHAR(40),
        notes VARCHAR(300),
        paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
        void_reason VARCHAR(300),
        voided_by INTEGER REFERENCES users(id),
        voided_at TIMESTAMPTZ,
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_payments_request ON home_service_payments (request_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_home_service_payments_register ON home_service_payments (cash_register_id) WHERE cash_register_id IS NOT NULL');

    await ensureServiceManagementSchema(client);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  ensureSchema,
  STATUSES,
  DEFAULT_MAINTENANCE_TYPES,
  DEFAULT_KITCHEN_TYPES,
  DEFAULT_CLEANING_TYPES,
  DEFAULT_TIME_SLOTS
};
