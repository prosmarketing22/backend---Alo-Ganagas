const pool = require('../config/db');

/**
 * Migración automática del COBRO Y DEVOLUCIÓN UNIFICADOS (repartidor).
 *
 * customer_collection_operations es el encabezado de cada operación confirmada con el botón
 * "Confirmar cobro y devolución": guarda quién, cuándo, cuánto se cobró, cuántos envases se
 * recibieron y cómo quedó el cliente. Los movimientos reales siguen en sus tablas de siempre
 * (única fuente de verdad), enlazados a la operación:
 *   - dinero   → customer_credit_transactions (ABONO) + caja del repartidor
 *   - envases  → customer_loans / customer_loan_returns + empty_container_stock
 * request_key evita duplicar la operación si el repartidor presiona varias veces el botón.
 */
const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('CREATE SEQUENCE IF NOT EXISTS customer_collection_operation_seq');
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_collection_operations (
        id SERIAL PRIMARY KEY,
        operation_number VARCHAR(20) NOT NULL UNIQUE
          DEFAULT ('CD-' || lpad(nextval('customer_collection_operation_seq')::text, 6, '0')),
        request_key VARCHAR(64) UNIQUE,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        collected_by INTEGER NOT NULL REFERENCES users(id),
        cash_register_id INTEGER REFERENCES cash_registers(id),
        amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
        payment_method VARCHAR(20),
        mixed_payment_details JSONB,
        voucher_path TEXT,
        fise_dni VARCHAR(8),
        credit_transaction_id INTEGER REFERENCES customer_credit_transactions(id),
        debt_before NUMERIC(12, 2) NOT NULL DEFAULT 0,
        debt_after NUMERIC(12, 2) NOT NULL DEFAULT 0,
        balloons_returned INTEGER NOT NULL DEFAULT 0 CHECK (balloons_returned >= 0),
        bidons_returned INTEGER NOT NULL DEFAULT 0 CHECK (bidons_returned >= 0),
        balloons_before INTEGER NOT NULL DEFAULT 0,
        balloons_after INTEGER NOT NULL DEFAULT 0,
        bidons_before INTEGER NOT NULL DEFAULT 0,
        bidons_after INTEGER NOT NULL DEFAULT 0,
        warehouse_id INTEGER REFERENCES warehouses(id),
        assignment_id INTEGER,
        notes TEXT,
        status VARCHAR(10) NOT NULL DEFAULT 'active',
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_collection_operation_not_empty
          CHECK (amount > 0 OR balloons_returned > 0 OR bidons_returned > 0)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_collection_operations_collector
      ON customer_collection_operations (collected_by, date_time_registration DESC)
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_collection_operations_customer ON customer_collection_operations (customer_id)');

    // Vínculo de cada movimiento con la operación que lo originó
    await client.query('ALTER TABLE customer_loan_returns ADD COLUMN IF NOT EXISTS collection_operation_id INTEGER');
    await client.query('ALTER TABLE customer_credit_transactions ADD COLUMN IF NOT EXISTS collection_operation_id INTEGER');
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_loan_returns_date
      ON customer_loan_returns (date_time_registration DESC)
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
