const pool = require('../config/db');

/**
 * Obtener todos los productos con paginación y filtros
 */
const getAll = async ({ page = 1, limit = 10, product_type, balloon_type, brand_id, warehouse_id, status, search }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.description,
      p.product_type,
      p.balloon_type,
      p.brand_id,
      b.name as brand_name,
      p.warehouse_id,
      w.name as warehouse_name,
      p.unit_id,
      mu.name as unit_name,
      mu.abbreviation as unit_abbreviation,
      mu.allows_decimals as unit_allows_decimals,
      p.capacity,
      p.sale_price,
      p.cost,
      p.container_price,
      p.available_stock,
      p.minimum_stock,
      p.puntos_cliente,
      p.is_exchangeable,
      p.status,
      (p.status = 'active') AS is_active,
      p.image_path,
      p.user_id_registration,
      p.date_time_registration,
      p.user_id_modification,
      p.date_time_modification
    FROM products p
    LEFT JOIN brands b ON p.brand_id = b.id
    LEFT JOIN warehouses w ON p.warehouse_id = w.id
    LEFT JOIN measurement_units mu ON p.unit_id = mu.id
    WHERE p.status <> 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (product_type) {
    // Soporta múltiples tipos separados por coma (ej: BALON_GAS,BIDON_AGUA)
    const types = product_type.split(',').map(t => t.trim());
    if (types.length === 1) {
      query += ` AND p.product_type = $${paramIndex++}`;
      params.push(types[0]);
    } else {
      const placeholders = types.map((_, i) => `$${paramIndex + i}`).join(', ');
      query += ` AND p.product_type IN (${placeholders})`;
      types.forEach(t => params.push(t));
      paramIndex += types.length;
    }
  }

  if (balloon_type) {
    query += ` AND p.balloon_type = $${paramIndex++}`;
    params.push(balloon_type);
  }

  if (brand_id) {
    query += ` AND p.brand_id = $${paramIndex++}`;
    params.push(brand_id);
  }

  if (warehouse_id) {
    query += ` AND p.warehouse_id = $${paramIndex++}`;
    params.push(warehouse_id);
  }

  if (status) {
    query += ` AND p.status = $${paramIndex++}`;
    params.push(status);
  }

  if (search) {
    query += ` AND (p.name ILIKE $${paramIndex} OR p.code ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY p.id DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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
 * Obtener producto por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.description,
      p.product_type,
      p.balloon_type,
      p.brand_id,
      b.name as brand_name,
      p.warehouse_id,
      w.name as warehouse_name,
      p.unit_id,
      mu.name as unit_name,
      mu.abbreviation as unit_abbreviation,
      mu.allows_decimals as unit_allows_decimals,
      p.capacity,
      p.sale_price,
      p.cost,
      p.container_price,
      p.available_stock,
      p.minimum_stock,
      p.puntos_cliente,
      p.is_exchangeable,
      p.status,
      (p.status = 'active') AS is_active,
      p.image_path,
      p.user_id_registration,
      p.date_time_registration,
      p.user_id_modification,
      p.date_time_modification
    FROM products p
    LEFT JOIN brands b ON p.brand_id = b.id
    LEFT JOIN warehouses w ON p.warehouse_id = w.id
    LEFT JOIN measurement_units mu ON p.unit_id = mu.id
    WHERE p.id = $1 AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Obtener producto por código
 */
const getByCode = async (code) => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.product_type,
      p.balloon_type,
      p.brand_id,
      p.status
    FROM products p
    WHERE p.code = $1 AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [code]);
  return result.rows[0] || null;
};

const getByName = async (name, excludeId = null) => {
  const params = [name.trim()];
  let query = `
    SELECT id, code, name, product_type, status
    FROM products
    WHERE LOWER(TRIM(name)) = LOWER($1)
      AND status != 'deleted'
  `;
  if (excludeId) {
    params.push(excludeId);
    query += ` AND id <> $2`;
  }
  query += ` LIMIT 1`;
  const result = await pool.query(query, params);
  return result.rows[0] || null;
};

/**
 * Crear producto
 */
const create = async (data, userId) => {
  const query = `
    INSERT INTO products (
      code,
      name,
      description,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      unit_id,
      capacity,
      sale_price,
      cost,
      container_price,
      available_stock,
      minimum_stock,
      puntos_cliente,
      is_exchangeable,
      status,
      image_path,
      user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
    RETURNING id, code, name, description, product_type, balloon_type, brand_id, warehouse_id, unit_id,
              capacity, sale_price, cost, container_price, available_stock, minimum_stock,
              puntos_cliente, is_exchangeable, status, (status = 'active') AS is_active, image_path, date_time_registration
  `;
  const values = [
    data.code,
    data.name,
    data.description || null,
    data.product_type,
    data.balloon_type || null,
    data.brand_id,
    data.warehouse_id || null,
    data.unit_id || null,
    data.capacity || null,
    data.sale_price,
    data.cost || 0,
    data.container_price || 0,
    data.available_stock || 0,
    data.minimum_stock || 0,
    data.puntos_cliente || 0,
    data.is_exchangeable !== undefined ? data.is_exchangeable : false,
    data.status || 'active',
    data.image_path || null,
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Actualizar producto
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.code !== undefined) {
    fields.push(`code = $${paramIndex++}`);
    values.push(data.code);
  }
  if (data.name !== undefined) {
    fields.push(`name = $${paramIndex++}`);
    values.push(data.name);
  }
  if (data.description !== undefined) {
    fields.push(`description = $${paramIndex++}`);
    values.push(data.description);
  }
  if (data.product_type !== undefined) {
    fields.push(`product_type = $${paramIndex++}`);
    values.push(data.product_type);
  }
  if (data.balloon_type !== undefined) {
    fields.push(`balloon_type = $${paramIndex++}`);
    values.push(data.balloon_type);
  }
  if (data.brand_id !== undefined) {
    fields.push(`brand_id = $${paramIndex++}`);
    values.push(data.brand_id);
  }
  if (data.warehouse_id !== undefined) {
    fields.push(`warehouse_id = $${paramIndex++}`);
    values.push(data.warehouse_id);
  }
  if (data.unit_id !== undefined) {
    fields.push(`unit_id = $${paramIndex++}`);
    values.push(data.unit_id);
  }
  if (data.capacity !== undefined) {
    fields.push(`capacity = $${paramIndex++}`);
    values.push(data.capacity);
  }
  if (data.sale_price !== undefined) {
    fields.push(`sale_price = $${paramIndex++}`);
    values.push(data.sale_price);
  }
  if (data.cost !== undefined) {
    fields.push(`cost = $${paramIndex++}`);
    values.push(data.cost);
  }
  if (data.container_price !== undefined) {
    fields.push(`container_price = $${paramIndex++}`);
    values.push(data.container_price);
  }
  if (data.available_stock !== undefined) {
    fields.push(`available_stock = $${paramIndex++}`);
    values.push(data.available_stock);
  }
  if (data.minimum_stock !== undefined) {
    fields.push(`minimum_stock = $${paramIndex++}`);
    values.push(data.minimum_stock);
  }
  if (data.puntos_cliente !== undefined) {
    fields.push(`puntos_cliente = $${paramIndex++}`);
    values.push(data.puntos_cliente);
  }
  if (data.is_exchangeable !== undefined) {
    fields.push(`is_exchangeable = $${paramIndex++}`);
    values.push(data.is_exchangeable);
  }
  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }
  if (data.image_path !== undefined) {
    fields.push(`image_path = $${paramIndex++}`);
    values.push(data.image_path);
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE products
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, code, name, description, product_type, balloon_type, brand_id, warehouse_id, unit_id,
              capacity, sale_price, cost, container_price, available_stock, minimum_stock,
              puntos_cliente, is_exchangeable, status, (status = 'active') AS is_active, image_path
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar producto (soft delete logico - status='deleted')
 * Los productos con status='deleted' se ocultan del frontend, reportes y stock,
 * y permiten reutilizar codigo/nombre al crear un nuevo producto.
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE products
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
 * Obtener resumen de stock por tipo de producto (con filtros opcionales)
 */
const getStockSummary = async ({ product_type, warehouse_id, status, search } = {}) => {
  let query = `
    SELECT
      product_type,
      COUNT(*) as total_products,
      SUM(available_stock) as total_available,
      SUM(CASE WHEN available_stock <= minimum_stock THEN 1 ELSE 0 END) as low_stock_count
    FROM products
    WHERE status <> 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  // Filtro de estado (por defecto 'active' si no se especifica)
  if (status) {
    query += ` AND status = $${paramIndex++}`;
    params.push(status);
  } else {
    query += ` AND status = 'active'`;
  }

  if (product_type) {
    const types = product_type.split(',').map(t => t.trim());
    if (types.length === 1) {
      query += ` AND product_type = $${paramIndex++}`;
      params.push(types[0]);
    } else {
      const placeholders = types.map((_, i) => `$${paramIndex + i}`).join(', ');
      query += ` AND product_type IN (${placeholders})`;
      types.forEach(t => params.push(t));
      paramIndex += types.length;
    }
  }

  if (warehouse_id) {
    query += ` AND warehouse_id = $${paramIndex++}`;
    params.push(warehouse_id);
  }

  if (search) {
    query += ` AND (name ILIKE $${paramIndex} OR code ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  query += ` GROUP BY product_type ORDER BY product_type`;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener productos con stock bajo el mínimo
 */
const getLowStock = async () => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.product_type,
      p.balloon_type,
      b.name as brand_name,
      w.name as warehouse_name,
      p.available_stock,
      p.minimum_stock,
      (p.minimum_stock - p.available_stock) as deficit
    FROM products p
    LEFT JOIN brands b ON p.brand_id = b.id
    LEFT JOIN warehouses w ON p.warehouse_id = w.id
    WHERE p.status = 'active'
      AND p.available_stock <= p.minimum_stock
    ORDER BY (p.minimum_stock - p.available_stock) DESC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Actualizar stock de un producto
 */
const updateStock = async (id, field, quantity, userId) => {
  const allowedFields = ['available_stock'];

  if (!allowedFields.includes(field)) {
    throw new Error('Campo de stock no válido');
  }

  const query = `
    UPDATE products
    SET ${field} = $1,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $3
    RETURNING id, code, name, available_stock
  `;

  const result = await pool.query(query, [quantity, userId, id]);
  return result.rows[0] || null;
};

/**
 * Obtener stock de productos en un almacen especifico
 */
const getStockByWarehouse = async (warehouseId) => {
  const query = `
    SELECT
      pws.product_id,
      pws.warehouse_id,
      pws.available_stock,
      pws.minimum_stock,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      p.status,
      b.name AS brand_name
    FROM product_warehouse_stock pws
    JOIN products p ON pws.product_id = p.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE pws.warehouse_id = $1
      AND p.status = 'active'
    ORDER BY p.product_type, p.name
  `;
  const result = await pool.query(query, [warehouseId]);
  return result.rows;
};

module.exports = {
  getAll,
  getById,
  getByCode,
  getByName,
  create,
  update,
  remove,
  getStockSummary,
  getLowStock,
  updateStock,
  getStockByWarehouse
};
