const pool = require('../config/db');

// ============================================================
// PAGOS DESDE LA APP DEL CLIENTE - Migración automática (aditiva)
//
// - payment_method_configs.app_enabled: el GERENTE decide qué métodos se
//   ofrecen para pagar desde la App (independiente de is_active, que rige
//   para el repartidor y la caja).
// - app_payment_settings: interruptor general "Habilitar pago en la App".
// - app_payments: un pago por pedido (PENDIENTE → EN_VERIFICACION → PAGADO /
//   OBSERVADO; ANULADO cuando se descarta). Solo puede haber UN pago no
//   anulado por pedido (índice único parcial).
// - app_payment_events: historial de cada pago (quién, cuándo y qué cambió).
//
// Un pago NUNCA se confirma solo por recibir una captura: lo confirma el
// GERENTE declarando que verificó el ingreso real del dinero.
// ============================================================

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE payment_method_configs
      ADD COLUMN IF NOT EXISTS app_enabled BOOLEAN NOT NULL DEFAULT false
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_payment_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        enabled BOOLEAN NOT NULL DEFAULT false,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id)
      )
    `);
    await client.query(`
      INSERT INTO app_payment_settings (id, enabled) VALUES (1, false)
      ON CONFLICT (id) DO NOTHING
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_payments (
        id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL REFERENCES orders(id),
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        payment_method VARCHAR(20) NOT NULL
          CHECK (payment_method IN ('YAPE', 'PLIN', 'TRANSFERENCIA')),
        bank_account_id INTEGER REFERENCES bank_accounts(id),
        amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
        status VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE'
          CHECK (status IN ('PENDIENTE', 'EN_VERIFICACION', 'PAGADO', 'OBSERVADO', 'ANULADO')),
        destination JSONB,
        operation_number VARCHAR(40),
        payer_name VARCHAR(120),
        customer_note VARCHAR(300),
        voucher_path VARCHAR(500),
        voucher_sha256 CHAR(64),
        submitted_at TIMESTAMPTZ,
        submit_count INTEGER NOT NULL DEFAULT 0,
        verified_by INTEGER REFERENCES users(id),
        verified_at TIMESTAMPTZ,
        verified_operation_number VARCHAR(40),
        review_note VARCHAR(300),
        applied_at TIMESTAMPTZ,
        applied_by INTEGER REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_register INTEGER REFERENCES users(id)
      )
    `);

    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_app_payments_open_order
      ON app_payments (order_id) WHERE status <> 'ANULADO'
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_app_payments_order ON app_payments (order_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_app_payments_customer ON app_payments (customer_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_app_payments_status ON app_payments (status)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_app_payments_created ON app_payments (created_at)');
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_payments_operation
      ON app_payments (upper(operation_number)) WHERE operation_number IS NOT NULL
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_payments_voucher_hash
      ON app_payments (voucher_sha256) WHERE voucher_sha256 IS NOT NULL
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_payment_events (
        id SERIAL PRIMARY KEY,
        app_payment_id INTEGER NOT NULL REFERENCES app_payments(id),
        action VARCHAR(20) NOT NULL,
        from_status VARCHAR(20),
        to_status VARCHAR(20),
        note VARCHAR(300),
        details JSONB,
        user_id INTEGER REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_payment_events_payment
      ON app_payment_events (app_payment_id, created_at)
    `);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = { ensureSchema };
