const pool = require('../config/db');

const CONTAINER_TYPE_LABELS = {
  BALON_GAS: 'Balon de Gas',
  BIDON_AGUA: 'Bidon de Agua'
};

const getByType = async (warehouseId = null) => {
  let query, params;

  if (warehouseId) {
    query = `
      SELECT container_type, warehouse_id, empty_stock, updated_at,
             w.name AS warehouse_name
      FROM empty_container_stock ecs
      JOIN warehouses w ON ecs.warehouse_id = w.id
      WHERE ecs.warehouse_id = $1
      ORDER BY container_type
    `;
    params = [warehouseId];
  } else {
    query = `
      SELECT container_type, SUM(empty_stock) AS empty_stock
      FROM empty_container_stock
      GROUP BY container_type
      ORDER BY container_type
    `;
    params = [];
  }

  const result = await pool.query(query, params);

  if (!warehouseId) {
    const totals = { BALON_GAS: 0, BIDON_AGUA: 0 };
    result.rows.forEach(row => {
      totals[row.container_type] = parseInt(row.empty_stock) || 0;
    });
    return totals;
  }

  return result.rows;
};

const getByWarehouse = async (warehouseId) => {
  const query = `
    SELECT ecs.container_type, ecs.empty_stock, ecs.updated_at,
           w.name AS warehouse_name
    FROM empty_container_stock ecs
    JOIN warehouses w ON ecs.warehouse_id = w.id
    WHERE ecs.warehouse_id = $1
    ORDER BY ecs.container_type
  `;
  const result = await pool.query(query, [warehouseId]);
  return result.rows;
};

const getAll = async () => {
  const query = `
    SELECT ecs.container_type, ecs.warehouse_id, ecs.empty_stock, ecs.updated_at,
           w.name AS warehouse_name
    FROM empty_container_stock ecs
    JOIN warehouses w ON ecs.warehouse_id = w.id
    WHERE w.status = 'active'
    ORDER BY w.name, ecs.container_type
  `;
  const result = await pool.query(query);
  return result.rows;
};

const increment = async (containerType, warehouseId, quantity, client = null) => {
  const db = client || pool;

  const query = `
    INSERT INTO empty_container_stock (container_type, warehouse_id, empty_stock, updated_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (container_type, warehouse_id)
    DO UPDATE SET empty_stock = empty_container_stock.empty_stock + $3, updated_at = NOW()
  `;

  await db.query(query, [containerType, warehouseId, quantity]);
};

const decrement = async (containerType, warehouseId, quantity, client = null) => {
  const db = client || pool;

  const stockQuery = await db.query(
    `SELECT empty_stock FROM empty_container_stock WHERE container_type = $1 AND warehouse_id = $2`,
    [containerType, warehouseId]
  );

  const currentStock = stockQuery.rows[0]?.empty_stock || 0;
  const label = CONTAINER_TYPE_LABELS[containerType] || containerType;

  if (currentStock < quantity) {
    const warehouseQuery = await db.query('SELECT name FROM warehouses WHERE id = $1', [warehouseId]);
    const warehouseName = warehouseQuery.rows[0]?.name || 'almacen';
    throw new Error(`Stock insuficiente de ${label} vacios en "${warehouseName}". Disponible: ${currentStock}, Solicitado: ${quantity}`);
  }

  await db.query(`
    UPDATE empty_container_stock
    SET empty_stock = empty_stock - $3,
        updated_at = NOW()
    WHERE container_type = $1 AND warehouse_id = $2
  `, [containerType, warehouseId, quantity]);
};

const transfer = async (containerType, sourceWarehouseId, destWarehouseId, quantity, client = null) => {
  const db = client || pool;

  await decrement(containerType, sourceWarehouseId, quantity, db);
  await increment(containerType, destWarehouseId, quantity, db);
};

const adjust = async (containerType, warehouseId, newStock, client = null) => {
  const db = client || pool;

  const query = `
    INSERT INTO empty_container_stock (container_type, warehouse_id, empty_stock, updated_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (container_type, warehouse_id)
    DO UPDATE SET empty_stock = $3, updated_at = NOW()
  `;

  await db.query(query, [containerType, warehouseId, newStock]);
};

module.exports = {
  CONTAINER_TYPE_LABELS,
  getByType,
  getByWarehouse,
  getAll,
  increment,
  decrement,
  transfer,
  adjust
};
