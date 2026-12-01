/**
 * Origen del pedido (fragmentos SQL compartidos): quién lo registró y cuándo.
 *
 * orders.user_id_register guarda el usuario que creó el pedido:
 *  - el propio cliente desde su aplicativo (portal / app móvil)  -> CLIENTE
 *  - la recepcionista de Base que tomó la llamada                -> BASE
 *  - Gerencia desde el sistema web                               -> GERENCIA
 * Requiere los alias `o` (orders) y `c` (customers) en la consulta.
 */
const ORDER_ORIGIN_JOIN = `
  LEFT JOIN users origin_user ON origin_user.id = o.user_id_register
  LEFT JOIN roles origin_role ON origin_role.id = origin_user.role_id
`;

/** Expresión del origen (sin alias), para usarla también en filtros WHERE */
const ORDER_ORIGIN_SQL = `
  CASE
    WHEN o.user_id_register IS NULL OR origin_user.id IS NULL THEN 'DESCONOCIDO'
    WHEN o.user_id_register = c.user_id OR UPPER(origin_role.name) = 'CLIENTE' THEN 'CLIENTE'
    WHEN UPPER(origin_role.name) = 'GERENTE' THEN 'GERENCIA'
    WHEN UPPER(origin_role.name) = 'BASE' THEN 'BASE'
    WHEN UPPER(origin_role.name) = 'REPARTIDOR' THEN 'REPARTIDOR'
    ELSE 'DESCONOCIDO'
  END`;

const ORDER_ORIGIN_COLUMNS = `
  ${ORDER_ORIGIN_SQL} AS order_origin,
  origin_user.full_name AS created_by_name,
  COALESCE(o.date_time_register, o.order_datetime) AS created_at
`;

module.exports = { ORDER_ORIGIN_JOIN, ORDER_ORIGIN_COLUMNS, ORDER_ORIGIN_SQL };
