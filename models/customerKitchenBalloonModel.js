const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');

// ============================================================
// BALONES QUE USA EL CLIENTE, POR COCINA
//
// El GERENTE indica qué balón de gas usa cada cocina del cliente (un restaurante
// puede tener varias cocinas con balones distintos). En la tienda de la App esos
// productos llevan la etiqueta «BALÓN QUE USAS». Es solo una referencia visual:
// el cliente puede comprar cualquier otro producto.
//
// Tabla customer_kitchen_balloons (migración automática al arrancar):
//   una fila = una cocina + el balón que usa (una cocina puede repetirse si usa
//   dos balones distintos). Se guarda siempre la lista completa (reemplazo).
// ============================================================

const MAX_ROWS = 30;
const KITCHEN_NAME_MAX = 60;

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_kitchen_balloons (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        kitchen_name VARCHAR(${KITCHEN_NAME_MAX}) NOT NULL,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        user_id_registration INTEGER REFERENCES users(id) ON DELETE SET NULL,
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_customer_kitchen_balloons_customer ON customer_kitchen_balloons (customer_id)'
    );
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_kitchen_balloons
      ON customer_kitchen_balloons (customer_id, LOWER(kitchen_name), product_id)
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const BALLOON_TYPE_LABELS = { NORMAL: 'Normal', PREMIUM: 'Premium' };

const formatCapacity = (capacity) => {
  const value = parseFloat(capacity);
  if (!value) return null;
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/\.?0+$/, '')} kg`;
};

/** "PROGAS Normal · 10 kg" (o el nombre del producto si le falta marca/tipo). */
const describeBalloon = (row) => {
  const type = BALLOON_TYPE_LABELS[row.balloon_type];
  const base = row.brand_name && type ? `${row.brand_name} ${type}` : row.product_name;
  const capacity = formatCapacity(row.capacity);
  return capacity ? `${base} · ${capacity}` : base;
};

const mapRow = (row) => ({
  id: row.id,
  kitchen_name: row.kitchen_name,
  product_id: row.product_id,
  product_name: row.product_name,
  product_code: row.product_code,
  product_status: row.product_status,
  brand_name: row.brand_name || null,
  balloon_type: row.balloon_type || null,
  capacity: row.capacity !== null && row.capacity !== undefined ? parseFloat(row.capacity) : null,
  label: describeBalloon(row)
});

/** Cocinas configuradas del cliente con el balón de cada una (en el orden guardado). */
const getByCustomer = async (customerId, db = pool) => {
  const result = await db.query(
    `SELECT
       ckb.id, ckb.kitchen_name, ckb.product_id,
       p.name AS product_name, p.code AS product_code, p.status AS product_status,
       p.balloon_type, p.capacity, b.name AS brand_name
     FROM customer_kitchen_balloons ckb
     JOIN products p ON p.id = ckb.product_id
     LEFT JOIN brands b ON b.id = p.brand_id
     WHERE ckb.customer_id = $1
     ORDER BY ckb.sort_order ASC, ckb.id ASC`,
    [customerId]
  );
  return result.rows.map(mapRow);
};

/** Balones que se pueden elegir: productos BALON_GAS activos. */
const getBalloonOptions = async () => {
  const result = await pool.query(
    `SELECT p.id, p.name AS product_name, p.code AS product_code, p.status AS product_status,
            p.balloon_type, p.capacity, b.name AS brand_name
     FROM products p
     LEFT JOIN brands b ON b.id = p.brand_id
     WHERE p.product_type = 'BALON_GAS' AND p.status = 'active'
     ORDER BY b.name ASC NULLS LAST, p.balloon_type ASC NULLS LAST, p.capacity ASC NULLS LAST, p.name ASC`
  );
  return result.rows.map((row) => ({
    id: row.id,
    product_name: row.product_name,
    product_code: row.product_code,
    brand_name: row.brand_name || null,
    balloon_type: row.balloon_type || null,
    capacity: row.capacity !== null ? parseFloat(row.capacity) : null,
    label: describeBalloon(row)
  }));
};

/**
 * Para la tienda de la App: Map product_id → [nombres de cocina] del cliente.
 * Solo lectura; quien la usa debe tolerar errores (la tienda no depende de esto).
 */
const getKitchensByProduct = async (customerId) => {
  const result = await pool.query(
    `SELECT product_id, kitchen_name
     FROM customer_kitchen_balloons
     WHERE customer_id = $1
     ORDER BY sort_order ASC, id ASC`,
    [customerId]
  );
  const map = new Map();
  result.rows.forEach(({ product_id: productId, kitchen_name: kitchen }) => {
    if (!map.has(productId)) map.set(productId, []);
    map.get(productId).push(kitchen);
  });
  return map;
};

const validationError = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * Normaliza la lista recibida: nombre de cocina (vacío = "Cocina N"), balón obligatorio,
 * sin filas repetidas (misma cocina + mismo balón).
 */
const normalizeRows = (rows) => {
  if (!Array.isArray(rows)) throw validationError('La lista de cocinas no es válida');
  if (rows.length > MAX_ROWS) throw validationError(`Máximo ${MAX_ROWS} cocinas por cliente`);

  const seen = new Set();
  const clean = [];
  rows.forEach((row, index) => {
    const productId = parseInt(row?.product_id, 10);
    if (!productId) throw validationError(`Elige el balón de la cocina ${index + 1}`);
    const name = String(row?.kitchen_name ?? '').replace(/\s+/g, ' ').trim().slice(0, KITCHEN_NAME_MAX)
      || `Cocina ${index + 1}`;
    const key = `${name.toLowerCase()}|${productId}`;
    if (seen.has(key)) return;
    seen.add(key);
    clean.push({ kitchen_name: name, product_id: productId });
  });
  return clean;
};

const describeList = (rows) =>
  rows.length ? rows.map((r) => `${r.kitchen_name}: ${r.label}`).join('; ') : null;

/**
 * Reemplaza la configuración completa del cliente y deja el cambio en su historial,
 * en una sola transacción.
 * @param {number} customerId
 * @param {Array<{kitchen_name, product_id}>} rows
 * @param {Object} actor - req.user
 */
const replaceForCustomer = async (customerId, rows, actor) => {
  const clean = normalizeRows(rows);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serializa guardados simultáneos del mismo cliente
    const customer = await client.query('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [customerId]);
    if (customer.rows.length === 0) {
      throw Object.assign(new Error('Cliente no encontrado'), { status: 404 });
    }

    const before = await getByCustomer(customerId, client);

    if (clean.length) {
      // Balones de gas activos; uno que ya estaba configurado puede quedarse aunque
      // luego se haya desactivado (la tienda simplemente no lo muestra).
      const kept = new Set(before.map((r) => r.product_id));
      const ids = [...new Set(clean.map((r) => r.product_id))];
      const valid = await client.query(
        `SELECT id, status FROM products WHERE id = ANY($1::int[]) AND product_type = 'BALON_GAS' AND status <> 'deleted'`,
        [ids]
      );
      const validIds = new Set(valid.rows.filter((r) => r.status === 'active' || kept.has(r.id)).map((r) => r.id));
      if (ids.some((id) => !validIds.has(id))) throw validationError('Solo se pueden elegir balones de gas activos');
    }

    await client.query('DELETE FROM customer_kitchen_balloons WHERE customer_id = $1', [customerId]);
    for (let i = 0; i < clean.length; i += 1) {
      await client.query(
        `INSERT INTO customer_kitchen_balloons (customer_id, kitchen_name, product_id, sort_order, user_id_registration)
         VALUES ($1, $2, $3, $4, $5)`,
        [customerId, clean[i].kitchen_name, clean[i].product_id, i, actor?.id || null]
      );
    }

    const after = await getByCustomer(customerId, client);
    const from = describeList(before);
    const to = describeList(after);
    if (from !== to) {
      await customerHistoryModel.log(client, {
        customerId,
        action: customerHistoryModel.ACTIONS.BALONES_COCINA,
        changes: [{
          field: 'kitchen_balloons',
          label: 'Balones que usa',
          from: from || 'Sin configurar',
          to: to || 'Sin configurar'
        }],
        actor,
        source: customerHistoryModel.SOURCES.CLIENTES
      });
    }

    await client.query('COMMIT');
    return after;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  ensureSchema,
  getByCustomer,
  getBalloonOptions,
  getKitchensByProduct,
  replaceForCustomer,
  MAX_ROWS,
  KITCHEN_NAME_MAX
};
