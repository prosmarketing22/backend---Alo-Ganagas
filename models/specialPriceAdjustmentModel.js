const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');

// ============================================================
// AJUSTE MASIVO DE PRECIOS ESPECIALES (solo Gerencia)
//
// Reglas:
//  - Solo se tocan precios especiales YA configurados (special_prices
//    activos). Nunca el precio regular del producto ni los puntos.
//  - Cada precio conserva su valor individual: se le suma/resta el monto
//    (o porcentaje) solicitado; nunca se reemplazan todos por un mismo monto.
//  - Si un precio quedaría en S/ 0 o menos, se omite (no hay precios negativos).
//  - Cada ajuste queda registrado (lote + detalle por precio) y puede
//    revertirse: solo se restauran los precios que nadie cambió después.
// ============================================================

const DIRECTIONS = ['INCREMENTO', 'DISMINUCION'];
const MODES = ['MONTO', 'PORCENTAJE'];
const MAX_AMOUNT = 10000;
const MAX_PERCENT = 500;

const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const round2 = (value) => Math.round(value * 100) / 100;

const ensureSchema = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS special_price_adjustments (
      id SERIAL PRIMARY KEY,
      direction VARCHAR(12) NOT NULL CHECK (direction IN ('INCREMENTO', 'DISMINUCION')),
      mode VARCHAR(12) NOT NULL CHECK (mode IN ('MONTO', 'PORCENTAJE')),
      value NUMERIC(10,2) NOT NULL CHECK (value > 0),
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      product_label VARCHAR(150) NOT NULL,
      customer_label VARCHAR(150) NOT NULL,
      affected_customers INTEGER NOT NULL DEFAULT 0,
      affected_prices INTEGER NOT NULL DEFAULT 0,
      skipped_prices INTEGER NOT NULL DEFAULT 0,
      notes VARCHAR(255),
      status VARCHAR(12) NOT NULL DEFAULT 'APLICADO' CHECK (status IN ('APLICADO', 'REVERTIDO')),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reverted_at TIMESTAMPTZ,
      reverted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reverted_prices INTEGER,
      revert_conflicts INTEGER
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS special_price_adjustment_items (
      id SERIAL PRIMARY KEY,
      adjustment_id INTEGER NOT NULL REFERENCES special_price_adjustments(id) ON DELETE CASCADE,
      special_price_id INTEGER REFERENCES special_prices(id) ON DELETE SET NULL,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      previous_price NUMERIC(10,2) NOT NULL,
      new_price NUMERIC(10,2) NOT NULL,
      applied_amount NUMERIC(10,2) NOT NULL,
      revert_status VARCHAR(12) CHECK (revert_status IN ('REVERTIDO', 'CONFLICTO'))
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_spa_created ON special_price_adjustments (created_at DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_spai_adjustment ON special_price_adjustment_items (adjustment_id)');
};

/**
 * Valida los parámetros del ajuste.
 */
const normalizeParams = (input = {}) => {
  const direction = String(input.direction || '').toUpperCase();
  const mode = String(input.mode || '').toUpperCase();
  const value = round2(Number(input.value));
  const productId = input.product_id ? parseInt(input.product_id, 10) : null;
  const customerId = input.customer_id ? parseInt(input.customer_id, 10) : null;

  if (!DIRECTIONS.includes(direction)) throw httpError(400, 'Indica si el ajuste es un incremento o una disminución');
  if (!MODES.includes(mode)) throw httpError(400, 'Indica si el ajuste es un monto fijo (S/) o un porcentaje (%)');
  if (!Number.isFinite(value) || value <= 0) throw httpError(400, 'El ajuste debe ser mayor a 0');
  if (mode === 'MONTO' && value > MAX_AMOUNT) throw httpError(400, `El monto no puede superar S/ ${MAX_AMOUNT}`);
  if (mode === 'PORCENTAJE' && value > MAX_PERCENT) throw httpError(400, `El porcentaje no puede superar ${MAX_PERCENT}%`);
  if (input.product_id && !Number.isInteger(productId)) throw httpError(400, 'Producto inválido');
  if (input.customer_id && !Number.isInteger(customerId)) throw httpError(400, 'Cliente inválido');

  return { direction, mode, value, productId, customerId };
};

/** Nuevo precio de un precio especial individual */
const computeNewPrice = (current, { direction, mode, value }) => {
  const sign = direction === 'INCREMENTO' ? 1 : -1;
  const next = mode === 'MONTO'
    ? current + sign * value
    : current * (1 + sign * (value / 100));
  return round2(next);
};

/**
 * Precios especiales activos alcanzados por el ajuste.
 * @param {object} db - pool o client (con FOR UPDATE al aplicar)
 */
const loadTargets = async (db, { productId, customerId }, { lock = false } = {}) => {
  const params = [];
  const conditions = [`sp.status = 'active'`, `p.status <> 'deleted'`, `c.status <> 'deleted'`];
  if (productId) {
    params.push(productId);
    conditions.push(`sp.product_id = $${params.length}`);
  }
  if (customerId) {
    params.push(customerId);
    conditions.push(`sp.customer_id = $${params.length}`);
  }
  const result = await db.query(`
    SELECT sp.id AS special_price_id, sp.customer_id, sp.product_id, sp.price,
      u.full_name AS customer_name, c.address, c.district,
      p.name AS product_name, p.sale_price AS regular_price
    FROM special_prices sp
    JOIN customers c ON c.id = sp.customer_id
    JOIN users u ON u.id = c.user_id
    JOIN products p ON p.id = sp.product_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY u.full_name, p.name
    ${lock ? 'FOR UPDATE OF sp' : ''}
  `, params);
  return result.rows;
};

const buildPlan = (rows, params) => {
  const items = [];
  const skipped = [];
  rows.forEach((row) => {
    const previous = round2(Number(row.price));
    const next = computeNewPrice(previous, params);
    const base = {
      special_price_id: row.special_price_id,
      customer_id: row.customer_id,
      customer_name: row.customer_name,
      address: row.address,
      district: row.district,
      product_id: row.product_id,
      product_name: row.product_name,
      regular_price: round2(Number(row.regular_price)),
      previous_price: previous,
      new_price: next,
      applied_amount: round2(next - previous)
    };
    if (next <= 0) skipped.push({ ...base, reason: 'Quedaría en S/ 0.00 o menos' });
    else if (next === previous) skipped.push({ ...base, reason: 'El ajuste no cambia el precio' });
    else items.push(base);
  });
  return {
    items,
    skipped,
    summary: {
      affected_customers: new Set(items.map((i) => i.customer_id)).size,
      affected_prices: items.length,
      affected_products: new Set(items.map((i) => i.product_id)).size,
      skipped_prices: skipped.length
    }
  };
};

const labelsFor = async (db, { productId, customerId }) => {
  const [product, customer] = await Promise.all([
    productId ? db.query('SELECT name FROM products WHERE id = $1', [productId]) : null,
    customerId ? db.query('SELECT u.full_name FROM customers c JOIN users u ON u.id = c.user_id WHERE c.id = $1', [customerId]) : null
  ]);
  if (productId && !product.rows[0]) throw httpError(404, 'Producto no encontrado');
  if (customerId && !customer.rows[0]) throw httpError(404, 'Cliente no encontrado');
  return {
    productLabel: productId ? product.rows[0].name : 'Todos los productos con precio especial',
    customerLabel: customerId ? customer.rows[0].full_name : 'Todos los clientes con precio especial'
  };
};

/**
 * Vista previa: qué precios cambiarían y cómo (no guarda nada).
 */
const preview = async (input) => {
  const params = normalizeParams(input);
  const labels = await labelsFor(pool, params);
  const rows = await loadTargets(pool, params);
  return { params, ...labels, ...buildPlan(rows, params) };
};

/** Un registro en el historial de cada cliente afectado */
const logCustomerHistory = async (client, items, actor, notes) => {
  const byCustomer = new Map();
  items.forEach((item) => {
    if (!byCustomer.has(item.customer_id)) byCustomer.set(item.customer_id, []);
    byCustomer.get(item.customer_id).push(item);
  });
  for (const [customerId, list] of byCustomer) {
    await customerHistoryModel.log(client, {
      customerId,
      action: customerHistoryModel.ACTIONS.PRECIO_ESPECIAL,
      changes: list.map((item) => ({
        field: 'special_price',
        label: `Precio especial · ${item.product_name}`,
        from: `S/ ${Number(item.previous_price).toFixed(2)}`,
        to: `S/ ${Number(item.new_price).toFixed(2)}`
      })),
      actor,
      source: customerHistoryModel.SOURCES.CLIENTES,
      notes
    });
  }
};

/**
 * Aplica el ajuste. Vuelve a calcular dentro de la transacción (con los
 * precios bloqueados); si el resultado ya no coincide con la vista previa
 * que vio Gerencia, se rechaza para que la revise de nuevo.
 */
const apply = async (input, actor) => {
  const params = normalizeParams(input);
  const expected = input.expected_prices !== undefined ? parseInt(input.expected_prices, 10) : null;
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 200) : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const labels = await labelsFor(client, params);
    const rows = await loadTargets(client, params, { lock: true });
    const plan = buildPlan(rows, params);

    if (plan.items.length === 0) throw httpError(400, 'No hay precios especiales que ajustar con estos filtros');
    if (expected !== null && expected !== plan.items.length) {
      throw httpError(409, 'Los precios especiales cambiaron desde la vista previa. Revisa la vista previa nuevamente.');
    }

    const batch = await client.query(`
      INSERT INTO special_price_adjustments (
        direction, mode, value, product_id, customer_id, product_label, customer_label,
        affected_customers, affected_prices, skipped_prices, notes, user_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *
    `, [
      params.direction, params.mode, params.value, params.productId, params.customerId,
      labels.productLabel.slice(0, 150), labels.customerLabel.slice(0, 150),
      plan.summary.affected_customers, plan.summary.affected_prices, plan.summary.skipped_prices,
      notes, actor?.id || null
    ]);
    const adjustmentId = batch.rows[0].id;

    for (const item of plan.items) {
      await client.query(
        `UPDATE special_prices
         SET price = $2, user_id_modification = $3, date_time_modification = NOW()
         WHERE id = $1`,
        [item.special_price_id, item.new_price, actor?.id || null]
      );
      await client.query(`
        INSERT INTO special_price_adjustment_items (
          adjustment_id, special_price_id, customer_id, product_id, previous_price, new_price, applied_amount
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [adjustmentId, item.special_price_id, item.customer_id, item.product_id, item.previous_price, item.new_price, item.applied_amount]);
    }

    await logCustomerHistory(client, plan.items, actor, `Ajuste masivo de precios especiales #${adjustmentId}`);
    await client.query('COMMIT');
    return { adjustment: batch.rows[0], summary: plan.summary, skipped: plan.skipped };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Reversión controlada: devuelve cada precio a su valor anterior solo si
 * sigue activo y con el precio que dejó este ajuste. Si alguien lo cambió
 * después, se respeta ese cambio y se informa como conflicto.
 */
const revert = async (adjustmentId, actor) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const batch = await client.query('SELECT * FROM special_price_adjustments WHERE id = $1 FOR UPDATE', [adjustmentId]);
    if (!batch.rows[0]) throw httpError(404, 'Ajuste no encontrado');
    if (batch.rows[0].status !== 'APLICADO') throw httpError(400, 'Este ajuste ya fue revertido');

    const items = await client.query(`
      SELECT i.*, sp.price AS current_price, sp.status AS current_status, p.name AS product_name
      FROM special_price_adjustment_items i
      LEFT JOIN special_prices sp ON sp.id = i.special_price_id
      JOIN products p ON p.id = i.product_id
      WHERE i.adjustment_id = $1
      FOR UPDATE OF i
    `, [adjustmentId]);

    const reverted = [];
    const conflicts = [];
    for (const item of items.rows) {
      const untouched = item.current_status === 'active' && Number(item.current_price) === Number(item.new_price);
      if (untouched) {
        await client.query(
          `UPDATE special_prices SET price = $2, user_id_modification = $3, date_time_modification = NOW() WHERE id = $1`,
          [item.special_price_id, item.previous_price, actor?.id || null]
        );
        await client.query(`UPDATE special_price_adjustment_items SET revert_status = 'REVERTIDO' WHERE id = $1`, [item.id]);
        reverted.push({ ...item, previous_price: item.new_price, new_price: item.previous_price });
      } else {
        await client.query(`UPDATE special_price_adjustment_items SET revert_status = 'CONFLICTO' WHERE id = $1`, [item.id]);
        conflicts.push(item);
      }
    }

    const updated = await client.query(`
      UPDATE special_price_adjustments
      SET status = 'REVERTIDO', reverted_at = NOW(), reverted_by = $2, reverted_prices = $3, revert_conflicts = $4
      WHERE id = $1
      RETURNING *
    `, [adjustmentId, actor?.id || null, reverted.length, conflicts.length]);

    await logCustomerHistory(client, reverted, actor, `Reversión del ajuste masivo #${adjustmentId}`);
    await client.query('COMMIT');
    return { adjustment: updated.rows[0], reverted: reverted.length, conflicts: conflicts.length };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const list = async ({ page = 1, limit = 15 } = {}) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 100);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const [rows, total] = await Promise.all([
    pool.query(`
      SELECT a.*, u.full_name AS user_name, ru.full_name AS reverted_by_name
      FROM special_price_adjustments a
      LEFT JOIN users u ON u.id = a.user_id
      LEFT JOIN users ru ON ru.id = a.reverted_by
      ORDER BY a.created_at DESC
      LIMIT $1 OFFSET $2
    `, [safeLimit, (safePage - 1) * safeLimit]),
    pool.query('SELECT COUNT(*)::int AS total FROM special_price_adjustments')
  ]);
  return {
    data: rows.rows,
    pagination: { page: safePage, limit: safeLimit, total: total.rows[0].total, totalPages: Math.ceil(total.rows[0].total / safeLimit) }
  };
};

const getItems = async (adjustmentId) => {
  const result = await pool.query(`
    SELECT i.*, u.full_name AS customer_name, p.name AS product_name,
      sp.price AS current_price, sp.status AS current_status
    FROM special_price_adjustment_items i
    JOIN customers c ON c.id = i.customer_id
    JOIN users u ON u.id = c.user_id
    JOIN products p ON p.id = i.product_id
    LEFT JOIN special_prices sp ON sp.id = i.special_price_id
    WHERE i.adjustment_id = $1
    ORDER BY u.full_name, p.name
  `, [adjustmentId]);
  return result.rows;
};

/**
 * Opciones de los filtros: productos y clientes que tienen precio especial.
 */
const getOptions = async () => {
  const [products, customers, totals] = await Promise.all([
    pool.query(`
      SELECT p.id, p.name, COUNT(*)::int AS special_prices
      FROM special_prices sp
      JOIN products p ON p.id = sp.product_id
      JOIN customers c ON c.id = sp.customer_id
      WHERE sp.status = 'active' AND p.status <> 'deleted' AND c.status <> 'deleted'
      GROUP BY p.id, p.name
      ORDER BY p.name
    `),
    pool.query(`
      SELECT c.id, u.full_name, c.address, c.district, COUNT(*)::int AS special_prices
      FROM special_prices sp
      JOIN customers c ON c.id = sp.customer_id
      JOIN users u ON u.id = c.user_id
      JOIN products p ON p.id = sp.product_id
      WHERE sp.status = 'active' AND p.status <> 'deleted' AND c.status <> 'deleted'
      GROUP BY c.id, u.full_name, c.address, c.district
      ORDER BY u.full_name
    `),
    pool.query(`
      SELECT COUNT(*)::int AS prices, COUNT(DISTINCT sp.customer_id)::int AS customers
      FROM special_prices sp
      JOIN products p ON p.id = sp.product_id
      JOIN customers c ON c.id = sp.customer_id
      WHERE sp.status = 'active' AND p.status <> 'deleted' AND c.status <> 'deleted'
    `)
  ]);
  return { products: products.rows, customers: customers.rows, totals: totals.rows[0] };
};

module.exports = {
  ensureSchema,
  preview,
  apply,
  revert,
  list,
  getItems,
  getOptions,
  computeNewPrice
};
