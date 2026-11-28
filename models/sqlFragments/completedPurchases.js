// ============================================================
// COMPRAS COMPLETADAS
// Una compra cuenta solo si el pedido fue ENTREGADO (no cancelado, no
// anulado, no pendiente de entrega) y la línea de detalle está activa.
// La fecha de la compra es la de entrega (o la de registro si no la tiene).
// Fuente única para: hábitos de compra del cliente (nuevo pedido y vista
// 360) y los reportes de frecuencia de compra y productos por cliente.
// ============================================================

/** Instante de la compra (requiere alias `o` = orders) */
const PURCHASED_AT = 'COALESCE(o.delivery_datetime, o.order_datetime)';

/** Día calendario de Lima de la compra */
const PURCHASE_DAY = `(${PURCHASED_AT} AT TIME ZONE 'America/Lima')::date`;

/** Pedido completado (alias `o`) */
const COMPLETED_ORDER = `o.status = 1 AND o.order_status = 'ENTREGADO'`;

/** Pedidos + líneas activas + producto + marca (alias o, od, p, b) */
const PURCHASE_LINES_FROM = `
  FROM orders o
  JOIN order_details od ON od.order_id = o.id AND od.status = 1
  JOIN products p ON p.id = od.product_id
  LEFT JOIN brands b ON b.id = p.brand_id
`;

/** Solo balones de gas (alias `p`) */
const GAS_PRODUCT = `p.product_type = 'BALON_GAS'`;

/**
 * Precio habitual de un producto: el precio unitario que más se repite en las
 * recargas (sin envase); si solo compró con envase, el más repetido en general.
 */
const HABITUAL_PRICE = `COALESCE(
  MODE() WITHIN GROUP (ORDER BY od.unit_price) FILTER (WHERE COALESCE(od.includes_container, false) = false),
  MODE() WITHIN GROUP (ORDER BY od.unit_price)
)`;

/**
 * Días entre compras de gas por cliente (días calendario distintos).
 * @param {string} extraWhere - condiciones adicionales (alias o, p)
 * Devuelve: customer_id, purchase_days, first_day, last_day, avg_gap, min_gap, max_gap
 */
const purchaseIntervalsSql = (extraWhere = '') => `
  WITH purchase_days AS (
    SELECT DISTINCT o.customer_id, ${PURCHASE_DAY} AS day
    ${PURCHASE_LINES_FROM}
    WHERE ${COMPLETED_ORDER} AND ${GAS_PRODUCT} ${extraWhere}
  ),
  gaps AS (
    SELECT customer_id, day,
      day - LAG(day) OVER (PARTITION BY customer_id ORDER BY day) AS gap
    FROM purchase_days
  )
  SELECT customer_id,
    COUNT(*)::int AS purchase_days,
    to_char(MIN(day), 'YYYY-MM-DD') AS first_day,
    to_char(MAX(day), 'YYYY-MM-DD') AS last_day,
    ROUND(AVG(gap)::numeric, 1) AS avg_gap,
    MIN(gap) AS min_gap,
    MAX(gap) AS max_gap
  FROM gaps
  GROUP BY customer_id
`;

module.exports = {
  PURCHASED_AT,
  PURCHASE_DAY,
  COMPLETED_ORDER,
  PURCHASE_LINES_FROM,
  GAS_PRODUCT,
  HABITUAL_PRICE,
  purchaseIntervalsSql
};
