const pool = require('../config/db');

// ============================================================
// RIESGO DE COBRANZA — reglas configurables (Gerencia)
//
// credit_risk_settings (una sola fila, id = 1):
//   Marcar automáticamente (cualquiera de las reglas activas):
//     · Deuda vencida: algún crédito lleva >= overdue_days días vencido y lo
//       vencido suma >= overdue_min_amount.
//     · Atrasos recurrentes: late_count o más créditos pagados (o aún
//       pendientes) con >= late_min_days días de atraso en los últimos
//       late_window_days días (0 = todo el historial).
//   Quitar automáticamente (solo si lo marcó el sistema; todas las
//   condiciones activas):
//     · Sin deuda vencida (siempre).
//     · clear_paid_orders pedidos entregados y pagados en la entrega
//       (sin crédito) desde que fue marcado.
//     · clear_min_days días mínimos en observación.
//   Al quitarlo manualmente: no volver a marcar durante manual_grace_days.
//
// customers.risk_*: quién/cuándo/por qué se marcó y cuándo se quitó.
// El trigger trg_customers_risk_tracking los mantiene en TODOS los caminos
// que cambian payment_behavior (ficha del cliente, cobros, motor
// automático), así que la información es siempre consistente.
// ============================================================

const DEFAULT_SETTINGS = {
  auto_flag_enabled: true,
  overdue_rule_enabled: true,
  overdue_days: 30,
  overdue_min_amount: 1,
  late_rule_enabled: true,
  late_count: 3,
  late_min_days: 15,
  late_window_days: 180,
  auto_clear_enabled: true,
  clear_paid_orders: 3,
  clear_min_days: 30,
  manual_grace_days: 30
};

// [mínimo, máximo] de cada valor numérico
const LIMITS = {
  overdue_days: [1, 365],
  overdue_min_amount: [0, 100000],
  late_count: [1, 50],
  late_min_days: [1, 365],
  late_window_days: [0, 1095],
  clear_paid_orders: [0, 50],
  clear_min_days: [0, 365],
  manual_grace_days: [0, 365]
};

const BOOLEAN_FIELDS = ['auto_flag_enabled', 'overdue_rule_enabled', 'late_rule_enabled', 'auto_clear_enabled'];
const NUMERIC_FIELDS = Object.keys(LIMITS);
const SETTINGS_COLUMNS = [...BOOLEAN_FIELDS, ...NUMERIC_FIELDS];

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS credit_risk_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        auto_flag_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        overdue_rule_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        overdue_days INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.overdue_days},
        overdue_min_amount NUMERIC(10,2) NOT NULL DEFAULT ${DEFAULT_SETTINGS.overdue_min_amount},
        late_rule_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        late_count INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.late_count},
        late_min_days INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.late_min_days},
        late_window_days INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.late_window_days},
        auto_clear_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        clear_paid_orders INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.clear_paid_orders},
        clear_min_days INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.clear_min_days},
        manual_grace_days INTEGER NOT NULL DEFAULT ${DEFAULT_SETTINGS.manual_grace_days},
        last_run_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        user_id_modification INTEGER
      )
    `);
    await client.query('INSERT INTO credit_risk_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');

    await client.query(`
      ALTER TABLE customers
        ADD COLUMN IF NOT EXISTS risk_source VARCHAR(10),
        ADD COLUMN IF NOT EXISTS risk_since TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS risk_reason VARCHAR(255),
        ADD COLUMN IF NOT EXISTS risk_cleared_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS risk_cleared_source VARCHAR(10)
    `);

    // Seguimiento del riesgo en cualquier cambio de payment_behavior.
    // El motor automático escribe risk_source explícitamente ('AUTO' al
    // marcar, NULL al quitar); si nadie lo toca, el cambio es manual.
    await client.query(`
      CREATE OR REPLACE FUNCTION fn_customers_risk_tracking() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.payment_behavior = 'RIESGO' AND NEW.risk_since IS NULL THEN
            NEW.risk_since := NOW();
            NEW.risk_source := COALESCE(NEW.risk_source, 'MANUAL');
            NEW.risk_reason := COALESCE(NEW.risk_reason, 'Calificado manualmente por Gerencia');
          END IF;
          RETURN NEW;
        END IF;

        IF NEW.payment_behavior IS NOT DISTINCT FROM OLD.payment_behavior THEN
          RETURN NEW;
        END IF;

        IF NEW.payment_behavior = 'RIESGO' THEN
          NEW.risk_since := NOW();
          IF NEW.risk_source IS NOT DISTINCT FROM OLD.risk_source THEN
            NEW.risk_source := 'MANUAL';
          END IF;
          IF NEW.risk_reason IS NOT DISTINCT FROM OLD.risk_reason THEN
            NEW.risk_reason := 'Calificado manualmente por Gerencia';
          END IF;
        ELSIF OLD.payment_behavior = 'RIESGO' THEN
          NEW.risk_cleared_at := NOW();
          NEW.risk_cleared_source := CASE
            WHEN NEW.risk_source IS DISTINCT FROM OLD.risk_source THEN 'AUTO'
            ELSE 'MANUAL'
          END;
          NEW.risk_source := NULL;
          NEW.risk_since := NULL;
          NEW.risk_reason := NULL;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `);
    await client.query('DROP TRIGGER IF EXISTS trg_customers_risk_tracking ON customers');
    await client.query(`
      CREATE TRIGGER trg_customers_risk_tracking
      BEFORE INSERT OR UPDATE OF payment_behavior ON customers
      FOR EACH ROW EXECUTE FUNCTION fn_customers_risk_tracking()
    `);

    // Clientes que ya estaban en riesgo antes de estas reglas: fecha y origen
    // tomados del último cambio registrado en su historial.
    await client.query(`
      UPDATE customers c
      SET risk_since = COALESCE(h.created_at, c.date_time_modification, NOW()),
          risk_source = CASE WHEN h.source = 'SISTEMA' THEN 'AUTO' ELSE 'MANUAL' END,
          risk_reason = COALESCE(LEFT(h.notes, 255),
            CASE WHEN h.source = 'SISTEMA'
              THEN 'Clasificado automáticamente por deuda vencida'
              ELSE 'Calificado manualmente por Gerencia' END)
      FROM customers c2
      LEFT JOIN LATERAL (
        SELECT l.created_at, l.source, l.notes
        FROM customer_audit_log l
        WHERE l.customer_id = c2.id AND l.action IN ('COMPORTAMIENTO_PAGO', 'CREACION', 'EDICION')
          AND l.changes::text ILIKE '%riesgo%'
        ORDER BY l.created_at DESC
        LIMIT 1
      ) h ON true
      WHERE c.id = c2.id AND c.payment_behavior = 'RIESGO' AND c.risk_since IS NULL
    `);

    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_customers_payment_behavior_risk
       ON customers (payment_behavior) WHERE payment_behavior = 'RIESGO'`
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const mapSettings = (row = {}) => {
  const settings = {};
  BOOLEAN_FIELDS.forEach((field) => {
    settings[field] = row[field] === undefined ? DEFAULT_SETTINGS[field] : Boolean(row[field]);
  });
  NUMERIC_FIELDS.forEach((field) => {
    const value = row[field] === undefined || row[field] === null ? DEFAULT_SETTINGS[field] : Number(row[field]);
    settings[field] = Number.isFinite(value) ? value : DEFAULT_SETTINGS[field];
  });
  settings.last_run_at = row.last_run_at || null;
  settings.updated_at = row.updated_at || null;
  return settings;
};

/**
 * Valida y completa una configuración recibida (para guardar o simular).
 * @returns {{ settings?: Object, error?: string }}
 */
const normalizeSettings = (input = {}, base = DEFAULT_SETTINGS) => {
  const settings = {};
  for (const field of BOOLEAN_FIELDS) {
    settings[field] = input[field] === undefined ? Boolean(base[field]) : input[field] === true || input[field] === 'true';
  }
  for (const field of NUMERIC_FIELDS) {
    const raw = input[field] === undefined || input[field] === '' ? base[field] : input[field];
    const value = Number(raw);
    const [min, max] = LIMITS[field];
    if (!Number.isFinite(value) || value < min || value > max) {
      return { error: `Valor inválido para "${field}": debe estar entre ${min} y ${max}` };
    }
    settings[field] = field === 'overdue_min_amount' ? Math.round(value * 100) / 100 : Math.round(value);
  }
  if (settings.auto_flag_enabled && !settings.overdue_rule_enabled && !settings.late_rule_enabled) {
    return { error: 'Activa al menos una regla para marcar automáticamente, o desactiva el marcado automático' };
  }
  return { settings };
};

const getSettings = async (db = pool) => {
  const result = await db.query('SELECT * FROM credit_risk_settings WHERE id = 1');
  return mapSettings(result.rows[0]);
};

const updateSettings = async (settings, userId) => {
  const values = SETTINGS_COLUMNS.map((field) => settings[field]);
  const assignments = SETTINGS_COLUMNS.map((field, index) => `${field} = $${index + 1}`).join(', ');
  const result = await pool.query(
    `UPDATE credit_risk_settings
     SET ${assignments}, updated_at = NOW(), user_id_modification = $${SETTINGS_COLUMNS.length + 1}
     WHERE id = 1
     RETURNING *`,
    [...values, userId || null]
  );
  return mapSettings(result.rows[0]);
};

const touchLastRun = async () => {
  await pool.query('UPDATE credit_risk_settings SET last_run_at = NOW() WHERE id = 1');
};

module.exports = {
  DEFAULT_SETTINGS,
  LIMITS,
  ensureSchema,
  normalizeSettings,
  getSettings,
  updateSettings,
  touchLastRun
};
