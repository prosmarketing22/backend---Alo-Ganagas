const pool = require('../config/db');

/**
 * Obtener todos los almacenes con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, status, name, is_main }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      w.id,
      w.name,
      w.address,
      w.is_main,
      w.status,
      (w.status = 'active') AS is_active,
      w.user_id_registration,
      w.date_time_registration,
      w.user_id_modification,
      w.date_time_modification,
      COUNT(DISTINCT pws.product_id) AS total_productos
    FROM warehouses w
    LEFT JOIN product_warehouse_stock pws ON w.id = pws.warehouse_id
    WHERE w.status != 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND w.status = $${paramIndex++}`;
    params.push(status);
  }

  if (name) {
    query += ` AND w.name ILIKE $${paramIndex++}`;
    params.push(`%${name}%`);
  }

  if (is_main !== undefined) {
    query += ` AND w.is_main = $${paramIndex++}`;
    params.push(is_main);
  }

  const countQuery = `SELECT COUNT(*) FROM warehouses w WHERE w.status != 'deleted'` +
    (status ? ` AND w.status = $1` : '') +
    (name ? ` AND w.name ILIKE $${status ? 2 : 1}` : '') +
    (is_main !== undefined ? ` AND w.is_main = $${(status ? 1 : 0) + (name ? 1 : 0) + 1}` : '');
  const countParams = params.slice(0, (status ? 1 : 0) + (name ? 1 : 0) + (is_main !== undefined ? 1 : 0));
  const countResult = await pool.query(countQuery, countParams);
  const total = parseInt(countResult.rows[0].count);

  query += ` GROUP BY w.id, w.name, w.address, w.is_main, w.status, w.user_id_registration, w.date_time_registration, w.user_id_modification, w.date_time_modification`;
  query += ` ORDER BY w.id DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows.map(row => ({
      ...row,
      total_productos: parseInt(row.total_productos) || 0
    })),
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener almacén por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      id,
      name,
      address,
      is_main,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM warehouses
    WHERE id = $1 AND status != 'deleted'
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener almacén por nombre
 */
const getByName = async (name) => {
  const query = `SELECT * FROM warehouses WHERE name = $1`;
  const result = await pool.query(query, [name]);
  return result.rows[0] || null;
};

/**
 * Obtener almacén principal
 */
const getMain = async () => {
  const query = `
    SELECT
      id,
      name,
      address,
      is_main,
      status,
      (status = 'active') AS is_active,
      user_id_registration,
      date_time_registration,
      user_id_modification,
      date_time_modification
    FROM warehouses
    WHERE is_main = true AND status = 'active'
    LIMIT 1
  `;
  const result = await pool.query(query);
  return result.rows[0] || null;
};

/**
 * Crear almacén
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO warehouses (
      name, address, is_main, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5)
    RETURNING id, name, address, is_main, status, (status = 'active') AS is_active, date_time_registration
  `;
  const values = [
    data.name,
    data.address || null,
    data.is_main || false,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar almacén
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.address !== undefined) {
    fields.push(`address = $${paramIndex++}`);
    values.push(data.address);
  }
  if (data.is_main !== undefined) {
    fields.push(`is_main = $${paramIndex++}`);
    values.push(data.is_main);
  }
  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE warehouses
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, name, address, is_main, status, (status = 'active') AS is_active
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar almacén (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE warehouses
    SET status = 'deleted',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

/**
 * Marcar almacén como principal
 * Desactiva todos los demás almacenes como principales
 */
const setAsMain = async (id, userId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      UPDATE warehouses
      SET is_main = false,
          user_id_modification = $1,
          date_time_modification = NOW()
      WHERE is_main = true
    `, [userId]);

    const result = await client.query(`
      UPDATE warehouses
      SET is_main = true,
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING id, name, address, is_main, status, (status = 'active') AS is_active
    `, [id, userId]);

    await client.query('COMMIT');
    return result.rows[0] || null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener almacenes que tengan stock disponible para una lista de productos
 * Retorna los almacenes junto con el stock disponible de cada producto solicitado
 * @param {Array} productIds - Array de IDs de productos
 * @param {Array} quantities - Array de cantidades requeridas (mismo orden que productIds)
 * @returns {Object} - Objeto con almacenes y su stock por producto
 */
const getWarehousesWithStockForProducts = async (productIds, quantities = []) => {
  if (!productIds || productIds.length === 0) {
    return { warehouses: [], stockByWarehouse: {} };
  }

  // Obtener todos los almacenes activos
  const warehousesQuery = `
    SELECT id, name, address, is_main
    FROM warehouses
    WHERE status = 'active'
    ORDER BY is_main DESC, name ASC
  `;
  const warehousesResult = await pool.query(warehousesQuery);
  const warehouses = warehousesResult.rows;

  // Obtener stock de todos los productos solicitados en todos los almacenes
  const stockQuery = `
    SELECT
      pws.warehouse_id,
      pws.product_id,
      pws.available_stock,
      p.name AS product_name,
      w.name AS warehouse_name
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    JOIN warehouses w ON pws.warehouse_id = w.id
    WHERE pws.product_id = ANY($1)
      AND w.status = 'active'
      AND p.status <> 'deleted'
    ORDER BY w.is_main DESC, w.name ASC
  `;
  const stockResult = await pool.query(stockQuery, [productIds]);

  // Organizar stock por almacén
  const stockByWarehouse = {};
  for (const row of stockResult.rows) {
    if (!stockByWarehouse[row.warehouse_id]) {
      stockByWarehouse[row.warehouse_id] = {
        warehouse_id: row.warehouse_id,
        warehouse_name: row.warehouse_name,
        products: {}
      };
    }
    stockByWarehouse[row.warehouse_id].products[row.product_id] = {
      product_id: row.product_id,
      product_name: row.product_name,
      available_stock: parseFloat(row.available_stock) || 0
    };
  }

  // Para cada almacén, verificar qué productos tienen stock suficiente
  const warehousesWithAvailability = warehouses.map(warehouse => {
    const warehouseStock = stockByWarehouse[warehouse.id] || { products: {} };
    const productsAvailability = productIds.map((productId, index) => {
      const productStock = warehouseStock.products[productId];
      const requiredQty = quantities[index] || 1;
      const availableStock = productStock?.available_stock || 0;
      return {
        product_id: productId,
        product_name: productStock?.product_name || null,
        available_stock: availableStock,
        required_quantity: requiredQty,
        has_sufficient_stock: availableStock >= requiredQty
      };
    });

    const allProductsAvailable = productsAvailability.every(p => p.has_sufficient_stock);
    const productsWithInsufficientStock = productsAvailability.filter(p => !p.has_sufficient_stock);

    return {
      ...warehouse,
      products_availability: productsAvailability,
      all_products_available: allProductsAvailable,
      products_with_insufficient_stock: productsWithInsufficientStock
    };
  });

  return {
    warehouses: warehousesWithAvailability,
    stockByWarehouse
  };
};

/**
 * Obtener almacenes que tengan stock suficiente para un producto específico
 * @param {number} productId - ID del producto
 * @param {number} quantity - Cantidad requerida
 * @returns {Array} - Array de almacenes con stock disponible
 */
const getWarehousesWithStockForProduct = async (productId, quantity = 1) => {
  const query = `
    SELECT
      w.id,
      w.name,
      w.address,
      w.is_main,
      pws.available_stock,
      p.name AS product_name
    FROM warehouses w
    JOIN product_warehouse_stock pws ON w.id = pws.warehouse_id
    JOIN products p ON pws.product_id = p.id
    WHERE pws.product_id = $1
      AND pws.available_stock >= $2
      AND w.status = 'active'
      AND p.status <> 'deleted'
    ORDER BY w.is_main DESC, pws.available_stock DESC, w.name ASC
  `;
  const result = await pool.query(query, [productId, quantity]);
  return result.rows.map(row => ({
    ...row,
    available_stock: parseFloat(row.available_stock) || 0
  }));
};

/**
 * Obtener stock de productos por almacén
 * @param {number} warehouseId - ID del almacén
 * @param {Array} productIds - Array de IDs de productos (opcional, si no se pasa retorna todos)
 * @returns {Array} - Array de productos con su stock en el almacén
 */
const getProductStockByWarehouse = async (warehouseId, productIds = null) => {
  let query = `
    SELECT
      pws.product_id,
      pws.available_stock,
      pws.minimum_stock,
      p.name AS product_name,
      p.code AS product_code,
      p.product_type,
      p.sale_price,
      p.is_exchangeable
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    WHERE pws.warehouse_id = $1
      AND p.status = 'active'
  `;
  const params = [warehouseId];

  if (productIds && productIds.length > 0) {
    query += ` AND pws.product_id = ANY($2)`;
    params.push(productIds);
  }

  query += ` ORDER BY p.name ASC`;

  const result = await pool.query(query, params);
  return result.rows.map(row => ({
    ...row,
    available_stock: parseFloat(row.available_stock) || 0,
    minimum_stock: parseFloat(row.minimum_stock) || 0
  }));
};

module.exports = {
  getAll,
  getById,
  getByName,
  getMain,
  create,
  update,
  remove,
  setAsMain,
  getWarehousesWithStockForProducts,
  getWarehousesWithStockForProduct,
  getProductStockByWarehouse
};
