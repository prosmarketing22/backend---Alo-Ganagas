const pool = require('../config/db');

/**
 * Obtener KPIs principales del dashboard ejecutivo
 * - Ventas del mes (total, cantidad de pedidos)
 * - Crecimiento vs mes anterior
 * - Clientes activos (cantidad, porcentaje del total)
 */
const getKPIs = async () => {
  const query = `
    WITH mes_actual AS (
      SELECT
        COALESCE(SUM(total), 0) as ventas_mes,
        COUNT(*) as cantidad_pedidos
      FROM orders
      WHERE order_status = 'ENTREGADO'
        AND status = 1
        AND DATE_TRUNC('month', delivery_datetime) = DATE_TRUNC('month', CURRENT_DATE)
    ),
    mes_anterior AS (
      SELECT
        COALESCE(SUM(total), 0) as ventas_mes_anterior
      FROM orders
      WHERE order_status = 'ENTREGADO'
        AND status = 1
        AND DATE_TRUNC('month', delivery_datetime) = DATE_TRUNC('month', CURRENT_DATE - INTERVAL '1 month')
    ),
    clientes_activos AS (
      SELECT
        COUNT(DISTINCT customer_id) as cantidad_activos
      FROM orders
      WHERE order_status = 'ENTREGADO'
        AND status = 1
        AND delivery_datetime >= CURRENT_DATE - INTERVAL '30 days'
    ),
    total_clientes AS (
      SELECT COUNT(*) as total
      FROM customers
      WHERE status = 'active'
    )
    SELECT
      ma.ventas_mes,
      ma.cantidad_pedidos,
      mant.ventas_mes_anterior,
      CASE
        WHEN mant.ventas_mes_anterior > 0
        THEN ROUND(((ma.ventas_mes - mant.ventas_mes_anterior) / mant.ventas_mes_anterior * 100)::numeric, 2)
        ELSE 0
      END as crecimiento_porcentaje,
      ca.cantidad_activos as clientes_activos,
      tc.total as total_clientes,
      CASE
        WHEN tc.total > 0
        THEN ROUND((ca.cantidad_activos::numeric / tc.total * 100)::numeric, 2)
        ELSE 0
      END as porcentaje_clientes_activos
    FROM mes_actual ma, mes_anterior mant, clientes_activos ca, total_clientes tc
  `;

  const result = await pool.query(query);
  return result.rows[0];
};

/**
 * Obtener datos de ventas mensuales de los últimos 6 meses
 * Para gráfico de líneas
 */
const getVentasMensuales = async () => {
  const query = `
    WITH meses AS (
      SELECT
        generate_series(
          DATE_TRUNC('month', CURRENT_DATE - INTERVAL '5 months'),
          DATE_TRUNC('month', CURRENT_DATE),
          '1 month'::interval
        ) as mes
    )
    SELECT
      TO_CHAR(m.mes, 'YYYY-MM') as mes,
      TO_CHAR(m.mes, 'Mon') as mes_nombre,
      COALESCE(SUM(o.total), 0) as total_ventas,
      COUNT(o.id) as cantidad_pedidos
    FROM meses m
    LEFT JOIN orders o ON
      DATE_TRUNC('month', o.delivery_datetime) = m.mes
      AND o.order_status = 'ENTREGADO'
      AND o.status = 1
    GROUP BY m.mes
    ORDER BY m.mes ASC
  `;

  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener operaciones pendientes
 * - Pedidos pendientes (count)
 * - Stock bajo (count de productos)
 * - Cobros pendientes (count de pedidos a crédito, monto total)
 */
const getOperacionesPendientes = async () => {
  const query = `
    SELECT
      (
        SELECT COUNT(*)
        FROM orders
        WHERE order_status IN ('PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO')
          AND status = 1
      ) as pedidos_pendientes,
      (
        SELECT COUNT(*)
        FROM products
        WHERE available_stock <= minimum_stock
          AND status = 'active'
      ) as stock_bajo,
      (
        SELECT COUNT(*)
        FROM orders
        WHERE is_credit = true
          AND order_status = 'ENTREGADO'
          AND status = 1
      ) as cobros_pendientes_count,
      (
        SELECT COALESCE(SUM(pending_debt), 0)
        FROM customers
        WHERE pending_debt > 0
          AND status = 'active'
      ) as cobros_pendientes_monto
  `;

  const result = await pool.query(query);
  return result.rows[0];
};

/**
 * Obtener alertas críticas
 * - Pedidos sin atender más de 1 hora
 * - Stock crítico (cantidad = 0)
 * - Clientes con deuda alta (más de 500 soles)
 */
const getAlertas = async () => {
  const query = `
    WITH pedidos_sin_atender AS (
      SELECT
        o.id,
        o.order_number,
        o.order_datetime,
        u.full_name as customer_name,
        o.total,
        EXTRACT(EPOCH FROM (NOW() - o.order_datetime))/3600 as horas_pendientes
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      JOIN users u ON c.user_id = u.id
      WHERE o.order_status = 'PENDIENTE'
        AND o.status = 1
        AND o.order_datetime < NOW() - INTERVAL '1 hour'
      ORDER BY o.order_datetime ASC
      LIMIT 5
    ),
    stock_critico AS (
      SELECT
        p.id,
        p.code,
        p.name,
        p.available_stock,
        p.minimum_stock,
        b.name as brand_name
      FROM products p
      JOIN brands b ON p.brand_id = b.id
      WHERE p.available_stock = 0
        AND p.status = 'active'
      ORDER BY p.name ASC
      LIMIT 5
    ),
    deudas_altas AS (
      SELECT
        c.id,
        u.full_name as customer_name,
        u.phone,
        c.pending_debt,
        c.credit_limit
      FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.pending_debt > 500
        AND c.status = 'active'
      ORDER BY c.pending_debt DESC
      LIMIT 5
    )
    SELECT
      (SELECT json_agg(row_to_json(pedidos_sin_atender)) FROM pedidos_sin_atender) as pedidos_sin_atender,
      (SELECT json_agg(row_to_json(stock_critico)) FROM stock_critico) as stock_critico,
      (SELECT json_agg(row_to_json(deudas_altas)) FROM deudas_altas) as deudas_altas
  `;

  const result = await pool.query(query);
  const data = result.rows[0];

  return {
    pedidos_sin_atender: data.pedidos_sin_atender || [],
    stock_critico: data.stock_critico || [],
    deudas_altas: data.deudas_altas || []
  };
};

/**
 * Obtener top productos más vendidos del mes
 */
const getTopProductos = async (limit = 5) => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.product_type,
      p.balloon_type,
      b.name as brand_name,
      SUM(od.quantity) as cantidad_vendida,
      COALESCE(SUM(od.subtotal), 0) as total_ventas,
      COUNT(DISTINCT od.order_id) as numero_pedidos
    FROM order_details od
    JOIN orders o ON od.order_id = o.id
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND od.status = 1
      AND p.status <> 'deleted'
      AND DATE_TRUNC('month', o.delivery_datetime) = DATE_TRUNC('month', CURRENT_DATE)
    GROUP BY p.id, p.code, p.name, p.product_type, p.balloon_type, b.name
    ORDER BY cantidad_vendida DESC
    LIMIT $1
  `;

  const result = await pool.query(query, [limit]);
  return result.rows;
};

/**
 * Obtener top clientes con más compras del mes
 */
const getTopClientes = async (limit = 5) => {
  const query = `
    SELECT
      c.id,
      u.full_name,
      u.phone,
      u.email,
      c.loyalty_level,
      COUNT(DISTINCT o.id) as cantidad_compras,
      COALESCE(SUM(o.total), 0) as total_comprado,
      MAX(o.delivery_datetime) as ultima_compra
    FROM customers c
    JOIN users u ON c.user_id = u.id
    JOIN orders o ON c.id = o.customer_id
    WHERE o.order_status = 'ENTREGADO'
      AND o.status = 1
      AND c.status = 'active'
      AND DATE_TRUNC('month', o.delivery_datetime) = DATE_TRUNC('month', CURRENT_DATE)
    GROUP BY c.id, u.full_name, u.phone, u.email, c.loyalty_level
    ORDER BY total_comprado DESC
    LIMIT $1
  `;

  const result = await pool.query(query, [limit]);
  return result.rows;
};

/**
 * Obtener dashboard completo del gerente (combinado)
 * Una sola consulta que retorna todos los datos necesarios
 */
const getDashboardCompleto = async () => {
  console.log('getDashboardCompleto - Ejecutando consultas...');

  try {
    console.log('-> Obteniendo KPIs...');
    const kpis = await getKPIs();
    console.log('-> KPIs OK');

    console.log('-> Obteniendo ventas mensuales...');
    const ventasMensuales = await getVentasMensuales();
    console.log('-> Ventas mensuales OK');

    console.log('-> Obteniendo operaciones...');
    const operaciones = await getOperacionesPendientes();
    console.log('-> Operaciones OK');

    console.log('-> Obteniendo alertas...');
    const alertas = await getAlertas();
    console.log('-> Alertas OK');

    console.log('-> Obteniendo top productos...');
    const topProductos = await getTopProductos(5);
    console.log('-> Top productos OK');

    console.log('-> Obteniendo top clientes...');
    const topClientes = await getTopClientes(5);
    console.log('-> Top clientes OK');

    return {
      kpis,
      ventasMensuales,
      operaciones,
      alertas,
      topProductos,
      topClientes
    };
  } catch (error) {
    console.error('Error en getDashboardCompleto model:', error.message);
    throw error;
  }
};

module.exports = {
  getKPIs,
  getVentasMensuales,
  getOperacionesPendientes,
  getAlertas,
  getTopProductos,
  getTopClientes,
  getDashboardCompleto
};
