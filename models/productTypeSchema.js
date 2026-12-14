const pool = require('../config/db');
const { PRODUCT_TYPES } = require('../utils/productTypes');

// ============================================================
// MIGRACIÓN AUTOMÁTICA - TIPOS (CATEGORÍAS) DE PRODUCTO
//
// products.product_type y brands.product_type están restringidos por un CHECK
// (chk_products_product_type / chk_brands_product_type). Al agregar una categoría
// en utils/productTypes.js (p. ej. LIMPIEZA_HOGAR) el CHECK se reemplaza aquí para
// aceptarla. Idempotente: si el CHECK ya admite todos los tipos no se toca la tabla
// (así un reinicio normal no toma bloqueos).
// ============================================================

const CONSTRAINTS = [
  { table: 'products', name: 'chk_products_product_type' },
  { table: 'brands', name: 'chk_brands_product_type' }
];

const typeList = PRODUCT_TYPES.map((t) => `'${t}'`).join(', ');

const ensureProductTypeCheck = async (client, { table, name }) => {
  const current = await client.query(
    `SELECT pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
      WHERE c.conname = $1 AND c.conrelid = $2::regclass`,
    [name, table]
  );
  const def = current.rows[0]?.def || '';
  if (def && PRODUCT_TYPES.every((t) => def.includes(`'${t}'`))) return false;

  await client.query(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${name}`);
  await client.query(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (product_type IN (${typeList}))`);
  return true;
};

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const constraint of CONSTRAINTS) {
      const changed = await ensureProductTypeCheck(client, constraint);
      if (changed) console.log(`[migración] ${constraint.name}: ahora admite ${PRODUCT_TYPES.join(', ')}`);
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
