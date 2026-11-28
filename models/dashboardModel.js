const pool = require('../config/db');

/**
 * Obtener pedidos pendientes (PENDIENTE, CONFIRMADO, ASIGNADO, EN_CAMINO)
 */
const getPendingOrders = async () => {
  const query = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.total,
      o.payment_method,
      o.order_datetime,
      o.scheduled_at,
      c.id as customer_id,
      u.full_name as customer_name,
      u.phone as customer_phone,
      o.delivery_address,
      d.full_name as deliverer_name
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.order_status IN ('PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO')
      AND o.status = 1
    ORDER BY o.order_datetime ASC
    LIMIT 20
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener estado de repartidores
 */
const getDeliverersStatus = async () => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.phone,
      COUNT(CASE WHEN o.order_status IN ('ASIGNADO', 'EN_CAMINO') THEN 1 END) as active_orders,
      COUNT(CASE WHEN o.order_status = 'ENTREGADO' AND DATE(o.delivery_datetime) = CURRENT_DATE THEN 1 END) as delivered_today,
      MAX(CASE WHEN o.order_status = 'EN_CAMINO' THEN o.id END) as current_order_id,
      MAX(CASE WHEN o.order_status = 'EN_CAMINO' THEN o.order_number END) as current_order_number
    FROM users u
    JOIN roles r ON u.role_id = r.id
    LEFT JOIN orders o ON u.id = o.deliverer_id AND o.status = 1
    WHERE r.code = 'REPARTIDOR'
      AND u.status = 'active'
    GROUP BY u.id, u.full_name, u.phone
    ORDER BY active_orders DESC, u.full_name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener resumen de stock (productos con stock bajo)
 */
const getStockSummary = async () => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.product_type,
      p.balloon_type,
      p.available_stock,
      p.minimum_stock,
      b.name as brand_name,
      w.name as warehouse_name,
      CASE
        WHEN p.available_stock = 0 THEN 'CRITICO'
        WHEN p.available_stock <= p.minimum_stock THEN 'BAJO'
        ELSE 'NORMAL'
      END as stock_status
    FROM products p
    JOIN brands b ON p.brand_id = b.id
    LEFT JOIN warehouses w ON p.warehouse_id = w.id
    WHERE p.status = 'active'
      AND p.available_stock <= p.minimum_stock
    ORDER BY p.available_stock ASC, p.name ASC
    LIMIT 15
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener pedidos activos en seguimiento (EN_CAMINO con detalles de ubicación)
 */
const getActiveOrders = async () => {
  const query = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.total,
      o.delivery_address,
      o.delivery_reference,
      o.latitude,
      o.longitude,
      o.in_transit_datetime,
      c.id as customer_id,
      u.full_name as customer_name,
      u.phone as customer_phone,
      o.deliverer_id,
      d.full_name as deliverer_name,
      d.phone as deliverer_phone,
      EXTRACT(EPOCH FROM (NOW() - o.in_transit_datetime)) as time_in_transit_seconds
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.order_status = 'EN_CAMINO'
      AND o.status = 1
    ORDER BY o.in_transit_datetime ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener estadísticas generales del dashboard
 */
const getDashboardStats = async () => {
  const query = `
    SELECT
      (SELECT COUNT(*) FROM orders WHERE order_status IN ('PENDIENTE', 'CONFIRMADO') AND status = 1) as pending_orders,
      (SELECT COUNT(*) FROM orders WHERE order_status IN ('ASIGNADO', 'EN_CAMINO') AND status = 1) as active_orders,
      (SELECT COUNT(*) FROM orders WHERE order_status = 'ENTREGADO' AND DATE(delivery_datetime) = CURRENT_DATE AND status = 1) as delivered_today,
      (SELECT COUNT(*) FROM products WHERE available_stock <= minimum_stock AND status = 'active') as low_stock_products,
      (SELECT COALESCE(SUM(total), 0) FROM orders WHERE order_status = 'ENTREGADO' AND DATE(delivery_datetime) = CURRENT_DATE AND status = 1) as sales_today,
      (SELECT COUNT(DISTINCT deliverer_id) FROM orders WHERE order_status IN ('ASIGNADO', 'EN_CAMINO') AND status = 1) as active_deliverers
  `;
  const result = await pool.query(query);
  return result.rows[0];
};

/**
 * Obtener datos base del dashboard (combinado)
 */
const getBaseDashboard = async () => {
  // Obtener conteo de pedidos pendientes
  const pendingCountQuery = `
    SELECT COUNT(*) as count
    FROM orders
    WHERE order_status IN ('PENDIENTE', 'CONFIRMADO')
      AND status = 1
  `;

  // Pedidos activos (ASIGNADO, EN_CAMINO)
  const activeOrdersQuery = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.total,
      o.delivery_address,
      o.order_datetime,
      o.scheduled_at,
      u.full_name as customer_name,
      d.full_name as deliverer_name
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.order_status IN ('CONFIRMADO', 'ASIGNADO', 'EN_CAMINO')
      AND o.status = 1
    ORDER BY o.order_datetime ASC
    LIMIT 10
  `;

  // Ejecutar consultas en paralelo
  const [pendingResult, activeResult, deliverers, stock] = await Promise.all([
    pool.query(pendingCountQuery),
    pool.query(activeOrdersQuery),
    getDeliverersStatus(),
    getStockSummary()
  ]);

  return {
    pendingCount: parseInt(pendingResult.rows[0].count, 10),
    activeOrders: activeResult.rows,
    deliverers,
    stock
  };
};

module.exports = {
  getPendingOrders,
  getDeliverersStatus,
  getStockSummary,
  getActiveOrders,
  getDashboardStats,
  getBaseDashboard
};
