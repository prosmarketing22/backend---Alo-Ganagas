const pool = require('../config/db');

/**
 * Migración automática del REPORTE DE UTILIDAD (bonos Ganagas y otros costos).
 *
 * - expense_categories.cost_type   Clasificación de cada categoría de gasto de caja:
 *                                  VARIABLE  = costo variable asociado a la venta (p. ej. combustible)
 *                                  OPERATIVO = gasto operativo general (mantenimiento, viáticos...)
 *                                  La configura Gerencia en Configuración > Categorías de Gastos.
 * - ganagas_movements.reward_origin Origen elegido por Gerencia al registrar un ajuste manual
 *                                  de saldo (AJUSTE | PROMOCIONAL | FIDELIDAD). En los bonos
 *                                  automáticos queda NULL: su origen se deriva del concepto
 *                                  (models/sqlFragments/ganagasRewards.js).
 *
 * Aditiva e idempotente: no modifica importes ni borra datos.
 */
const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const costTypeExists = await client.query(`
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'expense_categories' AND column_name = 'cost_type'
    `);

    if (costTypeExists.rowCount === 0) {
      await client.query(`
        ALTER TABLE expense_categories
          ADD COLUMN cost_type VARCHAR(20) NOT NULL DEFAULT 'OPERATIVO'
          CHECK (cost_type IN ('VARIABLE', 'OPERATIVO'))
      `);
      // Clasificación inicial (solo la primera vez): el combustible del reparto es un
      // costo variable de la venta; el resto queda como gasto operativo. Gerencia puede
      // cambiarlo después desde la configuración de categorías.
      await client.query(`
        UPDATE expense_categories SET cost_type = 'VARIABLE'
        WHERE name ILIKE '%combustible%' OR name ILIKE '%gasolina%'
      `);
    }

    await client.query(`
      ALTER TABLE ganagas_movements
        ADD COLUMN IF NOT EXISTS reward_origin VARCHAR(20)
        CHECK (reward_origin IS NULL OR reward_origin IN ('AJUSTE', 'PROMOCIONAL', 'FIDELIDAD'))
    `);

    // Consultas del reporte: gastos por caja y movimientos por fecha
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_cash_register_expenses_register
        ON cash_register_expenses (cash_register_id) WHERE status = 'active'
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ganagas_movements_date
        ON ganagas_movements (date_time_register)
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
