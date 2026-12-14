const pool = require('../config/db');

/**
 * Migración automática del módulo de COMPRAS A PROVEEDORES y CUENTAS POR PAGAR.
 *
 * - purchases          Cabecera de la compra (proveedor, documento, condición de pago, vencimiento).
 * - purchase_items     Detalle por producto: llenos recibidos, vacíos entregados, costo unitario y el
 *                      movimiento de inventario que generó (inventory_movements.purchase_id).
 * - purchase_payments  Pagos al proveedor (contado o abonos de una compra a crédito).
 *
 * Única fuente de verdad: lo pagado, el saldo y el estado de pago NO se guardan en la compra,
 * se calculan siempre desde purchase_payments (ver models/purchaseModel.js).
 * El stock lo sigue moviendo inventoryService.updateStock y el saldo de envases con el
 * proveedor lo sigue llevando supplier_loans (pestaña "Préstamos Proveedores").
 */
const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query('CREATE SEQUENCE IF NOT EXISTS purchase_number_seq');

    await client.query(`
      CREATE TABLE IF NOT EXISTS purchases (
        id SERIAL PRIMARY KEY,
        purchase_number VARCHAR(20) NOT NULL UNIQUE
          DEFAULT ('CP-' || lpad(nextval('purchase_number_seq')::text, 6, '0')),
        supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
        warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
        purchase_date DATE NOT NULL,
        document_type VARCHAR(20) NOT NULL DEFAULT 'SIN_DOCUMENTO',
        document_number VARCHAR(60),
        payment_condition VARCHAR(10) NOT NULL
          CHECK (payment_condition IN ('CONTADO', 'CREDITO')),
        credit_days INTEGER NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),
        due_date DATE,
        total NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
        notes TEXT,
        status VARCHAR(10) NOT NULL DEFAULT 'ACTIVA' CHECK (status IN ('ACTIVA', 'ANULADA')),
        cancel_reason VARCHAR(255),
        cancelled_at TIMESTAMPTZ,
        cancelled_by INTEGER REFERENCES users(id),
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases (supplier_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases (purchase_date DESC, id DESC)');

    await client.query(`
      CREATE TABLE IF NOT EXISTS purchase_items (
        id SERIAL PRIMARY KEY,
        purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id),
        quantity NUMERIC(12, 2) NOT NULL CHECK (quantity > 0),
        empties_given INTEGER NOT NULL DEFAULT 0 CHECK (empties_given >= 0),
        unit_cost NUMERIC(12, 2) NOT NULL CHECK (unit_cost >= 0),
        subtotal NUMERIC(12, 2) NOT NULL CHECK (subtotal >= 0),
        previous_cost NUMERIC(12, 2),
        cost_updated BOOLEAN NOT NULL DEFAULT FALSE,
        inventory_movement_id INTEGER REFERENCES inventory_movements(id),
        reversal_movement_id INTEGER REFERENCES inventory_movements(id)
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items (purchase_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchase_items_product ON purchase_items (product_id)');

    await client.query(`
      CREATE TABLE IF NOT EXISTS purchase_payments (
        id SERIAL PRIMARY KEY,
        purchase_id INTEGER NOT NULL REFERENCES purchases(id),
        payment_date DATE NOT NULL,
        amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
        payment_method VARCHAR(20) NOT NULL,
        operation_number VARCHAR(60),
        notes VARCHAR(255),
        batch_code VARCHAR(30),
        is_initial BOOLEAN NOT NULL DEFAULT FALSE,
        status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'annulled')),
        annul_reason VARCHAR(255),
        annulled_at TIMESTAMPTZ,
        annulled_by INTEGER REFERENCES users(id),
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Comprobante del pago (captura de Yape/Plin, voucher de transferencia o depósito) guardado en S3
    await client.query('ALTER TABLE purchase_payments ADD COLUMN IF NOT EXISTS voucher_path VARCHAR(500)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchase_payments_purchase ON purchase_payments (purchase_id)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_purchase_payments_date ON purchase_payments (payment_date DESC, id DESC)');

    // Vínculo con el módulo de movimientos: cada compra (y su anulación) queda en inventory_movements
    await client.query(`
      ALTER TABLE inventory_movements
        ADD COLUMN IF NOT EXISTS purchase_id INTEGER REFERENCES purchases(id)
    `);
    // Vacíos que se entregaron al proveedor en esa entrada (antes no quedaban en el historial)
    await client.query(`
      ALTER TABLE inventory_movements
        ADD COLUMN IF NOT EXISTS empties_given INTEGER NOT NULL DEFAULT 0
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_inventory_movements_purchase
        ON inventory_movements (purchase_id) WHERE purchase_id IS NOT NULL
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
