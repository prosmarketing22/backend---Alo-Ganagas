const pool = require('../config/db');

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
// ============================================================

const STATUSES = ['PENDIENTE', 'EN_EVALUACION', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'EN_PROCESO', 'FINALIZADO', 'CANCELADO'];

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
  DEFAULT_KITCHEN_TYPES,
  DEFAULT_CLEANING_TYPES,
  DEFAULT_TIME_SLOTS
};
