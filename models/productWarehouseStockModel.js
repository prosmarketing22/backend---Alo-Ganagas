const pool = require('../config/db');

/**
 * Obtener todos los registros de stock por producto y almacén con filtros
 */
const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    product_id,
    warehouse_id,
    status,
    min_stock
  } = filters;

  const offset = (page - 1) * limit;

  let query = `
    SELECT
      pws.id,
      pws.product_id,
      pws.warehouse_id,
      pws.available_stock,
      pws.minimum_stock,
      pws.status,
      pws.created_at,
      pws.updated_at,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      b.name AS brand_name,
      w.name AS warehouse_name,
      w.is_main,
      (pws.available_stock <= pws.minimum_stock) AS is_low_stock
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    JOIN warehouses w ON pws.warehouse_id = w.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE p.status = 'active' AND w.status = 'active'
  `;
  const params = [];
  let paramIndex = 1;

  if (product_id) {
    query += ` AND pws.product_id = $${paramIndex++}`;
    params.push(product_id);
  }

  if (warehouse_id) {
    query += ` AND pws.warehouse_id = $${paramIndex++}`;
    params.push(warehouse_id);
  }

  if (status) {
    query += ` AND pws.status = $${paramIndex++}`;
    params.push(status);
  }

  if (min_stock === 'true' || min_stock === true) {
    query += ` AND pws.available_stock <= pws.minimum_stock`;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY pws.id DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener stock de un producto en un almacén específico
 */
const getByProductAndWarehouse = async (productId, warehouseId) => {
  const query = `
    SELECT
      pws.id,
      pws.product_id,
      pws.warehouse_id,
      pws.available_stock,
      pws.minimum_stock,
      pws.status,
      pws.created_at,
      pws.updated_at,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      b.name AS brand_name,
      w.name AS warehouse_name,
      (pws.available_stock <= pws.minimum_stock) AS is_low_stock
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    JOIN warehouses w ON pws.warehouse_id = w.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE pws.product_id = $1 AND pws.warehouse_id = $2
      AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [productId, warehouseId]);
  return result.rows[0] || null;
};

/**
 * Obtener todos los productos de un almacén específico
 */
const getByWarehouse = async (warehouseId, filters = {}) => {
  const { status, min_stock } = filters;

  let query = `
    SELECT
      pws.id,
      pws.product_id,
      pws.warehouse_id,
      pws.available_stock,
      pws.minimum_stock,
      pws.status,
      pws.created_at,
      pws.updated_at,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      b.name AS brand_name,
      w.name AS warehouse_name,
      (pws.available_stock <= pws.minimum_stock) AS is_low_stock
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    JOIN warehouses w ON pws.warehouse_id = w.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE pws.warehouse_id = $1 AND p.status = 'active'
  `;
  const params = [warehouseId];
  let paramIndex = 2;

  if (status) {
    query += ` AND pws.status = $${paramIndex++}`;
    params.push(status);
  }

  if (min_stock === 'true' || min_stock === true) {
    query += ` AND pws.available_stock <= pws.minimum_stock`;
  }

  query += ` ORDER BY p.name ASC`;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener stock de un producto en todos los almacenes
 */
const getByProduct = async (productId, filters = {}) => {
  const { status, min_stock } = filters;

  let query = `
    SELECT
      pws.id,
      pws.product_id,
      pws.warehouse_id,
      pws.available_stock,
      pws.minimum_stock,
      pws.status,
      pws.created_at,
      pws.updated_at,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      b.name AS brand_name,
      w.name AS warehouse_name,
      w.is_main,
      (pws.available_stock <= pws.minimum_stock) AS is_low_stock
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    JOIN warehouses w ON pws.warehouse_id = w.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE pws.product_id = $1
      AND p.status <> 'deleted'
  `;
  const params = [productId];
  let paramIndex = 2;

  if (status) {
    query += ` AND pws.status = $${paramIndex++}`;
    params.push(status);
  }

  if (min_stock === 'true' || min_stock === true) {
    query += ` AND pws.available_stock <= pws.minimum_stock`;
  }

  query += ` ORDER BY w.name ASC`;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Crear o actualizar registro de stock (upsert)
 */
const upsert = async (productId, warehouseId, data) => {
  const {
    available_stock = 0,
    minimum_stock = 5,
    status = 'active'
  } = data;

  const query = `
    INSERT INTO product_warehouse_stock (
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status,
      updated_at
    )
    VALUES ($1, $2, $3, $4, $5, NOW())
    ON CONFLICT (product_id, warehouse_id)
    DO UPDATE SET
      available_stock = EXCLUDED.available_stock,
      minimum_stock = EXCLUDED.minimum_stock,
      status = EXCLUDED.status,
      updated_at = NOW()
    RETURNING
      id,
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status,
      created_at,
      updated_at
  `;

  const values = [
    productId,
    warehouseId,
    available_stock,
    minimum_stock,
    status
  ];

  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar stock directamente (reemplazo completo)
 */
const updateStock = async (productId, warehouseId, availableStock) => {
  const query = `
    UPDATE product_warehouse_stock
    SET
      available_stock = $3,
      updated_at = NOW()
    WHERE product_id = $1 AND warehouse_id = $2
    RETURNING
      id,
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status,
      updated_at
  `;

  const values = [productId, warehouseId, availableStock];
  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Incrementar o decrementar stock (delta positivo o negativo)
 */
const incrementStock = async (productId, warehouseId, availableDelta) => {
  const query = `
    UPDATE product_warehouse_stock
    SET
      available_stock = available_stock + $3,
      updated_at = NOW()
    WHERE product_id = $1 AND warehouse_id = $2
    RETURNING
      id,
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status,
      updated_at
  `;

  const values = [productId, warehouseId, availableDelta];
  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Asegurar que existe un registro para producto y almacén
 * Si no existe, lo crea con stock en 0
 */
const ensureExists = async (productId, warehouseId) => {
  const existing = await getByProductAndWarehouse(productId, warehouseId);

  if (existing) {
    return existing;
  }

  const query = `
    INSERT INTO product_warehouse_stock (
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status
    )
    VALUES ($1, $2, 0, 5, 'active')
    RETURNING
      id,
      product_id,
      warehouse_id,
      available_stock,
      minimum_stock,
      status,
      created_at,
      updated_at
  `;

  const result = await pool.query(query, [productId, warehouseId]);
  return result.rows[0];
};

/**
 * Refleja en el stock por almacén los datos editados del producto SIN tocar cantidades:
 *  - crea la fila del almacén asignado si aún no existe (con stock 0 y el estado del producto),
 *  - copia el stock mínimo a la fila de ese almacén,
 *  - si el estado cambió (applyStatusToAll), lo copia a TODAS las filas del producto.
 * Las cantidades solo cambian con movimientos de inventario (inventoryService.updateStock),
 * que dejan registro y recalculan el stock global (products.available_stock = suma).
 */
const syncProductSettings = async (productId, warehouseId, { minimum_stock, status, applyStatusToAll = false } = {}) => {
  const minimum = minimum_stock === undefined || minimum_stock === null || minimum_stock === ''
    ? null
    : minimum_stock;

  if (warehouseId) {
    await pool.query(`
      INSERT INTO product_warehouse_stock (product_id, warehouse_id, available_stock, minimum_stock, status, updated_at)
      VALUES ($1, $2, 0, COALESCE($3::numeric, 5), COALESCE($4::varchar, 'active'), NOW())
      ON CONFLICT (product_id, warehouse_id)
      DO UPDATE SET
        minimum_stock = COALESCE($3::numeric, product_warehouse_stock.minimum_stock),
        updated_at = NOW()
    `, [productId, warehouseId, minimum, status || null]);
  }

  if (applyStatusToAll && status) {
    await pool.query(
      'UPDATE product_warehouse_stock SET status = $1, updated_at = NOW() WHERE product_id = $2 AND status IS DISTINCT FROM $1',
      [status, productId]
    );
  }
};

module.exports = {
  getAll,
  getByProductAndWarehouse,
  getByWarehouse,
  getByProduct,
  upsert,
  updateStock,
  incrementStock,
  ensureExists,
  syncProductSettings
};
