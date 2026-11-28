const pool = require('../config/db');
const { buildLedger, suggestPaymentBehavior } = require('../services/creditLedgerService');
const {
  DEFAULT_CREDIT_DAYS,
  MAX_CREDIT_DAYS,
  PAYMENT_BEHAVIOR_LABELS
} = require('../utils/customerConstants');

// ============================================================
// MIGRACIÓN AUTOMÁTICA - PERFIL COMERCIAL Y DE CRÉDITO DEL CLIENTE
//
// Idempotente; se ejecuta al arrancar el servidor (index.js) dentro de una
// transacción. Agrega:
//   customers.registration_role   rol de quien registró al cliente (snapshot)
//   customers.credit_days         días de crédito autorizados
//   customers.payment_behavior    PUNTUAL | DEMORA | RIESGO
//   customer_audit_log            historial de modificaciones
//   customer_credit_transactions.credit_days / due_date
//                                 vencimiento propio de cada crédito (trigger)
//   customer_credit_transactions.payment_behavior
//                                 calificación vigente al registrar cada pago
//
// Los rellenos de datos existentes solo corren la primera vez (cuando la
// columna o tabla se crea), así nunca pisan cambios hechos después.
// ============================================================

const columnExists = async (client, table, column) => {
  const result = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return result.rows.length > 0;
};

const tableExists = async (client, table) => {
  const result = await client.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  return result.rows.length > 0;
};

const addConstraintIfMissing = async (client, table, name, definition) => {
  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}') THEN
        ALTER TABLE ${table} ADD CONSTRAINT ${name} ${definition};
      END IF;
    END $$;
  `);
};

/**
 * Columnas nuevas de customers.
 */
const ensureCustomerColumns = async (client) => {
  const isNew = {
    registration_role: !(await columnExists(client, 'customers', 'registration_role')),
    credit_days: !(await columnExists(client, 'customers', 'credit_days')),
    payment_behavior: !(await columnExists(client, 'customers', 'payment_behavior'))
  };

  await client.query('ALTER TABLE customers ADD COLUMN IF NOT EXISTS registration_role VARCHAR(20)');
  await client.query('ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_days INTEGER NOT NULL DEFAULT 0');
  await client.query("ALTER TABLE customers ADD COLUMN IF NOT EXISTS payment_behavior VARCHAR(20) NOT NULL DEFAULT 'PUNTUAL'");

  await addConstraintIfMissing(client, 'customers', 'chk_customers_payment_behavior',
    "CHECK (payment_behavior IN ('PUNTUAL', 'DEMORA', 'RIESGO'))");
  await addConstraintIfMissing(client, 'customers', 'chk_customers_credit_days',
    `CHECK (credit_days >= 0 AND credit_days <= ${MAX_CREDIT_DAYS})`);

  await client.query('CREATE INDEX IF NOT EXISTS idx_customers_payment_behavior ON customers (payment_behavior)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_customers_user_id_registration ON customers (user_id_registration)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_customers_date_time_registration ON customers (date_time_registration DESC)');

  if (isNew.registration_role) {
    // Rol de quien registró: el rol actual de ese usuario; sin usuario = auto-registro del cliente (app)
    await client.query(`
      UPDATE customers c
      SET registration_role = COALESCE((
        SELECT r.code
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE u.id = c.user_id_registration
      ), 'CLIENTE')
      WHERE c.registration_role IS NULL
    `);
  }

  if (isNew.credit_days) {
    // Clientes con crédito (o con historial de créditos) reciben los días por defecto
    await client.query(`
      UPDATE customers c
      SET credit_days = $1
      WHERE c.credit_limit > 0
         OR c.pending_debt > 0
         OR EXISTS (
           SELECT 1 FROM customer_credit_transactions t
           WHERE t.customer_id = c.id AND t.transaction_type = 'CARGO'
         )
    `, [DEFAULT_CREDIT_DAYS]);
  }

  return isNew;
};

/**
 * Tabla de historial de modificaciones.
 */
const ensureAuditTable = async (client) => {
  const isNew = !(await tableExists(client, 'customer_audit_log'));

  await client.query(`
    CREATE TABLE IF NOT EXISTS customer_audit_log (
      id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      action VARCHAR(30) NOT NULL,
      changes JSONB NOT NULL DEFAULT '[]'::jsonb,
      source VARCHAR(20) NOT NULL DEFAULT 'CLIENTES',
      notes VARCHAR(255),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_role VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await client.query(
    'CREATE INDEX IF NOT EXISTS idx_customer_audit_log_customer ON customer_audit_log (customer_id, created_at DESC)'
  );

  if (isNew) {
    // Punto de partida del historial: el registro de cada cliente existente
    await client.query(`
      INSERT INTO customer_audit_log (customer_id, action, changes, source, user_id, user_role, created_at)
      SELECT
        c.id,
        'CREACION',
        '[]'::jsonb,
        CASE WHEN c.user_id_registration IS NULL THEN 'PORTAL' ELSE 'CLIENTES' END,
        c.user_id_registration,
        c.registration_role,
        COALESCE(c.date_time_registration, NOW())
      FROM customers c
    `);
  }
};

/**
 * Vencimiento propio de cada crédito: due_date = día (Lima) del cargo + días de
 * crédito del cliente en ese momento. Lo fija un trigger, así cubre todos los
 * puntos donde se genera un cargo (entrega a crédito, pago mixto, ajustes).
 */
const ensureCreditDueDates = async (client) => {
  const isNew = !(await columnExists(client, 'customer_credit_transactions', 'due_date'));

  await client.query('ALTER TABLE customer_credit_transactions ADD COLUMN IF NOT EXISTS credit_days INTEGER');
  await client.query('ALTER TABLE customer_credit_transactions ADD COLUMN IF NOT EXISTS due_date DATE');
  await client.query('ALTER TABLE customer_credit_transactions ADD COLUMN IF NOT EXISTS payment_behavior VARCHAR(20)');
  await client.query(
    "CREATE INDEX IF NOT EXISTS idx_cct_due_date ON customer_credit_transactions (due_date) WHERE transaction_type = 'CARGO'"
  );

  await client.query(`
    CREATE OR REPLACE FUNCTION fn_cct_set_due_date() RETURNS trigger AS $$
    BEGIN
      IF NEW.transaction_type = 'CARGO' AND NEW.due_date IS NULL THEN
        IF NEW.credit_days IS NULL THEN
          SELECT COALESCE(credit_days, 0) INTO NEW.credit_days FROM customers WHERE id = NEW.customer_id;
        END IF;
        NEW.credit_days := COALESCE(NEW.credit_days, 0);
        NEW.due_date := (COALESCE(NEW.date_time_registration, NOW()) AT TIME ZONE 'America/Lima')::date + NEW.credit_days;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  await client.query('DROP TRIGGER IF EXISTS trg_cct_set_due_date ON customer_credit_transactions');
  await client.query(`
    CREATE TRIGGER trg_cct_set_due_date
    BEFORE INSERT ON customer_credit_transactions
    FOR EACH ROW EXECUTE FUNCTION fn_cct_set_due_date()
  `);

  if (isNew) {
    // Créditos existentes: vencen según los días configurados del cliente
    await client.query(`
      UPDATE customer_credit_transactions t
      SET credit_days = c.credit_days,
          due_date = (COALESCE(t.date_time_registration, NOW()) AT TIME ZONE 'America/Lima')::date + c.credit_days
      FROM customers c
      WHERE c.id = t.customer_id AND t.transaction_type = 'CARGO' AND t.due_date IS NULL
    `);
  }
};

/**
 * Calificación inicial calculada con el historial real de créditos (solo la
 * primera vez que existe la columna). Queda registrada en el historial como
 * cambio del sistema; desde ahí la define Gerencia.
 */
const classifyExistingCustomers = async (client) => {
  const result = await client.query(`
    SELECT t.id, t.customer_id, t.transaction_type, t.amount, t.date_time_registration,
           to_char(t.due_date, 'YYYY-MM-DD') AS due_date, t.credit_days, t.order_id, t.origin
    FROM customer_credit_transactions t
    WHERE t.status = 'active'
    ORDER BY t.customer_id, t.id
  `);

  const byCustomer = new Map();
  result.rows.forEach((row) => {
    if (!byCustomer.has(row.customer_id)) byCustomer.set(row.customer_id, []);
    byCustomer.get(row.customer_id).push(row);
  });

  for (const [customerId, transactions] of byCustomer) {
    const { summary } = buildLedger(transactions);
    const suggestion = suggestPaymentBehavior(summary);
    if (suggestion.behavior === 'PUNTUAL') continue;

    await client.query('UPDATE customers SET payment_behavior = $2 WHERE id = $1', [customerId, suggestion.behavior]);
    await client.query(
      `INSERT INTO customer_audit_log (customer_id, action, changes, source, notes)
       VALUES ($1, 'COMPORTAMIENTO_PAGO', $2::jsonb, 'SISTEMA', $3)`,
      [
        customerId,
        JSON.stringify([{
          field: 'payment_behavior',
          label: 'Comportamiento de pago',
          from: PAYMENT_BEHAVIOR_LABELS.PUNTUAL,
          to: PAYMENT_BEHAVIOR_LABELS[suggestion.behavior]
        }]),
        `Clasificación inicial según historial de créditos: ${suggestion.reason}`.slice(0, 255)
      ]
    );
  }
};

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const newColumns = await ensureCustomerColumns(client);
    await ensureAuditTable(client);
    await ensureCreditDueDates(client);
    if (newColumns.payment_behavior) {
      await classifyExistingCustomers(client);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = { ensureSchema };
