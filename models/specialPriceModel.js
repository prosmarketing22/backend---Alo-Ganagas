const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');

/**
 * Obtener precios especiales de un cliente
 */
const getByCustomerId = async (customerId) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status,
      sp.date_time_registration,
      p.code as product_code,
      p.name as product_name,
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points,
      p.product_type,
      b.name as brand_name
    FROM special_prices sp
    JOIN products p ON sp.product_id = p.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE sp.customer_id = $1 AND sp.status = 'active' AND p.status <> 'deleted'
    ORDER BY p.name ASC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

/**
 * Obtener precio especial por cliente y producto
 */
const getByCustomerAndProduct = async (customerId, productId) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status
    FROM special_prices sp
    WHERE sp.customer_id = $1 AND sp.product_id = $2 AND sp.status = 'active'
  `;
  const result = await pool.query(query, [customerId, productId]);
  return result.rows[0] || null;
};

/**
 * Obtener precio especial por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      sp.id,
      sp.customer_id,
      sp.product_id,
      sp.price,
      sp.special_points,
      sp.status,
      sp.date_time_registration,
      p.name as product_name,
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points
    FROM special_prices sp
    JOIN products p ON sp.product_id = p.id
    WHERE sp.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

// ------------------------------------------------------------
// Historial: todo cambio de precio especial queda en el historial del cliente
// ------------------------------------------------------------

const describePrice = (row) => {
  if (!row || row.status !== 'active') return null;
  const points = row.special_points !== null && row.special_points !== undefined
    ? ` · ${row.special_points} pts`
    : '';
  return `S/ ${(parseFloat(row.price) || 0).toFixed(2)}${points}`;
};

const getPriceState = async (db, customerId, productId) => {
  const result = await db.query(`
    SELECT sp.price, sp.special_points, sp.status, p.name AS product_name
    FROM products p
    LEFT JOIN special_prices sp ON sp.product_id = p.id AND sp.customer_id = $1
    WHERE p.id = $2
  `, [customerId, productId]);
  return result.rows[0] || null;
};

/**
 * Ejecuta una escritura de precio especial y registra el cambio (antes → después)
 * en el historial del cliente, en una sola transacción.
 */
const writeWithHistory = async ({ customerId, productId, actor, write }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const before = await getPriceState(client, customerId, productId);
    const row = await write(client);
    const after = await getPriceState(client, customerId, productId);

    const from = describePrice(before);
    const to = describePrice(after);
    if (row && from !== to) {
      await customerHistoryModel.log(client, {
        customerId,
        action: customerHistoryModel.ACTIONS.PRECIO_ESPECIAL,
        changes: [{
          field: 'special_price',
          label: `Precio especial · ${after?.product_name || before?.product_name || 'Producto'}`,
          from: from || 'Precio regular',
          to: to || 'Precio regular'
        }],
        actor,
        source: customerHistoryModel.SOURCES.CLIENTES
      });
    }

    await client.query('COMMIT');
    return row;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const getKeysById = async (id) => {
  const result = await pool.query('SELECT customer_id, product_id FROM special_prices WHERE id = $1', [id]);
  return result.rows[0] || null;
};

/**
 * Crear precio especial
 * @param {Object} actor - usuario autenticado { id, role_code }
 */
const create = (data, actor) => writeWithHistory({
  customerId: data.customer_id,
  productId: data.product_id,
  actor,
  write: async (db) => {
    const result = await db.query(`
      INSERT INTO special_prices (
        customer_id, product_id, price, special_points, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, 'active', $5)
      RETURNING *
    `, [
      data.customer_id,
      data.product_id,
      data.price,
      data.special_points !== undefined ? data.special_points : null,
      actor?.id || null
    ]);
    return result.rows[0];
  }
});

/**
 * Actualizar precio especial
 * @param {Object} actor - usuario autenticado { id, role_code }
 */
const update = async (id, data, actor) => {
  const keys = await getKeysById(id);
  if (!keys) return null;

  return writeWithHistory({
    customerId: keys.customer_id,
    productId: keys.product_id,
    actor,
    write: async (db) => {
      const fields = [];
      const values = [];
      const set = (column, value) => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };

      if (data.price !== undefined) set('price', data.price);
      if (data.special_points !== undefined) set('special_points', data.special_points);
      if (data.status !== undefined) set('status', data.status);
      set('user_id_modification', actor?.id || null);
      values.push(id);

      const result = await db.query(`
        UPDATE special_prices
        SET ${fields.join(', ')}, date_time_modification = NOW()
        WHERE id = $${values.length}
        RETURNING *
      `, values);
      return result.rows[0] || null;
    }
  });
};

/**
 * Eliminar precio especial (soft delete)
 * @param {Object} actor - usuario autenticado { id, role_code }
 */
const remove = async (id, actor) => {
  const keys = await getKeysById(id);
  if (!keys) return null;

  return writeWithHistory({
    customerId: keys.customer_id,
    productId: keys.product_id,
    actor,
    write: async (db) => {
      const result = await db.query(`
        UPDATE special_prices
        SET status = 'inactive',
            user_id_modification = $2,
            date_time_modification = NOW()
        WHERE id = $1
        RETURNING id
      `, [id, actor?.id || null]);
      return result.rows[0] || null;
    }
  });
};

/**
 * Eliminar físicamente (para upsert)
 */
const hardDelete = async (customerId, productId) => {
  const query = `
    DELETE FROM special_prices
    WHERE customer_id = $1 AND product_id = $2
  `;
  await pool.query(query, [customerId, productId]);
};

/**
 * Crear o actualizar precio especial (upsert)
 * @param {Object} actor - usuario autenticado { id, role_code }
 */
const upsert = (customerId, productId, price, specialPoints, actor) => writeWithHistory({
  customerId,
  productId,
  actor,
  write: async (db) => {
    const result = await db.query(`
      INSERT INTO special_prices (customer_id, product_id, price, special_points, user_id_registration)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (customer_id, product_id)
      DO UPDATE SET
        price = $3,
        special_points = $4,
        status = 'active',
        user_id_modification = $5,
        date_time_modification = NOW()
      RETURNING *
    `, [customerId, productId, price, specialPoints, actor?.id || null]);
    return result.rows[0];
  }
});

/**
 * Obtener el precio y puntos aplicables para un cliente y producto
 * (precio/puntos especiales si existen, sino regulares del producto)
 */
const getApplicablePrice = async (customerId, productId) => {
  const query = `
    SELECT
      p.sale_price as regular_price,
      p.puntos_cliente as regular_points,
      sp.price as special_price,
      sp.special_points,
      COALESCE(sp.price, p.sale_price) as applicable_price,
      COALESCE(sp.special_points, p.puntos_cliente) as applicable_points
    FROM products p
    LEFT JOIN special_prices sp ON sp.product_id = p.id
      AND sp.customer_id = $1
      AND sp.status = 'active'
    WHERE p.id = $2 AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [customerId, productId]);
  return result.rows[0] || null;
};

module.exports = {
  getByCustomerId,
  getByCustomerAndProduct,
  getById,
  create,
  update,
  remove,
  hardDelete,
  upsert,
  getApplicablePrice
};
