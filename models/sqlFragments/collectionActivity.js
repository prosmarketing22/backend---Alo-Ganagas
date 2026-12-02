/**
 * TODO LO COBRADO Y RECIBIDO DE CLIENTES (fragmentos SQL compartidos)
 *
 * Una fila por registro, con la misma forma para las dos fuentes:
 *  - OPERATION: operación CD- (cobro y devolución unificados, del repartidor o de Gerencia/Base)
 *  - LEGACY: cobros y devoluciones de otros flujos (sin operación CD-): cobro de crédito anterior,
 *    cobro de deuda o devolución al entregar un pedido. Se agrupan por cliente, usuario e instante
 *    de la transacción (NOW() es el mismo dentro de una transacción), así el cobro y la devolución
 *    hechos en el mismo registro salen juntos y nada se repite.
 * Mismas fuentes y criterios que la caja y el reporte de Gerencia.
 *
 * Lo usan la pestaña Pagados de Gerencia/Base (collectionStaffModel.listOperations) y el
 * Historial de Cobros del repartidor (collectionHistoryModel).
 */

const LIMA_TZ = 'America/Lima';

const dateRange = (column) => `
  ($1::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date >= $1::date)
  AND ($2::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date <= $2::date)
`;

/**
 * Deja disponible el CTE `activity`.
 * Parámetros: $1 desde, $2 hasta (YYYY-MM-DD o NULL), $3 usuario que cobró / recogió (NULL = todos).
 * tx_ids / return_ids: abonos y devoluciones que componen cada fila (para enlazar sus pedidos).
 */
const COLLECTION_ACTIVITY_CTE = `
  ops AS (
    SELECT 'OPERATION'::text AS source, o.id::text AS ref, o.operation_number::text AS operation_number,
           NULL::int AS order_id, o.customer_id, o.collected_by AS user_id, o.user_id_registration AS registered_by,
           o.date_time_registration AS moved_at, o.amount::float AS amount, o.payment_method::text AS payment_method,
           o.mixed_payment_details, o.debt_after::float AS debt_after,
           o.balloons_returned, o.bidons_returned, o.balloons_after, o.bidons_after,
           o.voucher_path::text AS voucher_path, o.notes::text AS notes, w.name::text AS warehouse_name,
           FALSE AS returned_on_delivery,
           ARRAY_REMOVE(ARRAY[o.credit_transaction_id], NULL)::int[] AS tx_ids,
           ARRAY(
             SELECT r.id FROM customer_loan_returns r
             WHERE r.collection_operation_id = o.id AND r.status = 'active'
           )::int[] AS return_ids
    FROM customer_collection_operations o
    LEFT JOIN warehouses w ON w.id = o.warehouse_id
    WHERE o.status = 'active' AND ${dateRange('o.date_time_registration')}
      AND ($3::int IS NULL OR o.collected_by = $3)
  ),
  legacy_moves AS (
    SELECT t.customer_id, t.collection_date AS moved_at, t.collected_by AS user_id, t.user_id_registration AS registered_by,
           t.amount, t.payment_method::text AS payment_method, t.new_debt, t.order_id, t.voucher_path::text AS voucher_path,
           NULL::text AS container_type, 0 AS quantity, NULL::text AS notes,
           t.id AS tx_id, NULL::int AS return_id
    FROM customer_credit_transactions t
    WHERE t.transaction_type = 'ABONO' AND t.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL') AND t.status = 'active'
      AND t.collection_operation_id IS NULL AND ${dateRange('t.collection_date')}
      AND ($3::int IS NULL OR t.collected_by = $3)
    UNION ALL
    SELECT r.customer_id, r.date_time_registration, r.returned_by, r.user_id_registration,
           NULL, NULL, NULL, NULL, NULL, l.container_type::text, r.quantity_returned, r.notes::text,
           NULL, r.id
    FROM customer_loan_returns r
    JOIN customer_loans l ON l.id = r.customer_loan_id
    WHERE r.status = 'active' AND l.debt_type = 'NOS_DEBEN'
      AND r.collection_operation_id IS NULL AND ${dateRange('r.date_time_registration')}
      AND ($3::int IS NULL OR r.returned_by = $3)
  ),
  legacy AS (
    SELECT 'LEGACY'::text AS source,
           'L-' || customer_id || '-' || COALESCE(user_id, 0) || '-' || FLOOR(EXTRACT(EPOCH FROM moved_at) * 1000000)::bigint AS ref,
           NULL::text AS operation_number, MAX(order_id) AS order_id, customer_id, user_id,
           MAX(registered_by) AS registered_by, moved_at,
           COALESCE(SUM(amount), 0)::float AS amount, MAX(payment_method) AS payment_method, NULL::jsonb AS mixed_payment_details,
           CASE WHEN COALESCE(SUM(amount), 0) > 0 THEN MIN(new_debt)::float END AS debt_after,
           COALESCE(SUM(quantity) FILTER (WHERE container_type = 'BALON_GAS'), 0)::int AS balloons_returned,
           COALESCE(SUM(quantity) FILTER (WHERE container_type = 'BIDON_AGUA'), 0)::int AS bidons_returned,
           NULL::int AS balloons_after, NULL::int AS bidons_after,
           MAX(voucher_path) AS voucher_path, MAX(notes) AS notes, NULL::text AS warehouse_name,
           COALESCE(BOOL_OR(notes ILIKE '%entrega%'), FALSE) AS returned_on_delivery,
           COALESCE(ARRAY_AGG(tx_id) FILTER (WHERE tx_id IS NOT NULL), '{}')::int[] AS tx_ids,
           COALESCE(ARRAY_AGG(return_id) FILTER (WHERE return_id IS NOT NULL), '{}')::int[] AS return_ids
    FROM legacy_moves
    GROUP BY customer_id, user_id, moved_at
  ),
  activity AS (
    SELECT * FROM ops
    UNION ALL
    SELECT * FROM legacy
  )
`;

/**
 * Pedidos relacionados con cada fila de `rows` (un CTE con la forma de `activity`, p. ej. la página
 * ya filtrada; por defecto `activity`). Requiere COLLECTION_ACTIVITY_CTE antes.
 * Deja disponible el CTE `related` (source, ref, related_orders jsonb, order_numbers text):
 *  - PAGO:    pedidos a crédito que cubrió el abono. Los abonos se registran por cliente, así que
 *             se aplican en orden FIFO sobre los cargos (igual que sqlFragments/orderCreditStatus):
 *             el libro se ancla a customers.pending_debt, de modo que una deuda inicial sin cargo
 *             (opening > 0) se paga primero y no se atribuye a ningún pedido.
 *  - ENVASE:  pedidos en los que se prestaron los envases devueltos.
 *  - ENTREGA: pedido en cuya entrega se cobró o recibió (flujos anteriores).
 */
const relatedOrdersCte = (rows = 'activity') => `
  ledger AS (
    SELECT t.id, t.customer_id, t.transaction_type, t.amount, t.order_id,
           SUM(CASE WHEN t.transaction_type = 'CARGO' THEN t.amount ELSE 0 END) OVER w AS cum_charge,
           SUM(CASE WHEN t.transaction_type = 'ABONO' THEN t.amount ELSE 0 END) OVER w AS cum_paid,
           c.pending_debt - SUM(CASE WHEN t.transaction_type = 'CARGO' THEN t.amount ELSE -t.amount END)
             OVER (PARTITION BY t.customer_id) AS opening
    FROM customer_credit_transactions t
    JOIN customers c ON c.id = t.customer_id
    WHERE t.status = 'active'
      AND t.customer_id IN (SELECT customer_id FROM ${rows} WHERE cardinality(tx_ids) > 0)
    WINDOW w AS (PARTITION BY t.customer_id ORDER BY t.id)
  ),
  paid_orders AS (
    SELECT p.id AS tx_id, ch.order_id,
           LEAST(p.cum_paid, ch.opening + ch.cum_charge)
             - GREATEST(p.cum_paid - p.amount, ch.opening + ch.cum_charge - ch.amount) AS applied
    FROM ledger p
    JOIN ledger ch ON ch.customer_id = p.customer_id
     AND ch.transaction_type = 'CARGO' AND ch.order_id IS NOT NULL AND ch.id < p.id
     AND ch.opening + ch.cum_charge - ch.amount < p.cum_paid
     AND ch.opening + ch.cum_charge > p.cum_paid - p.amount
    WHERE p.transaction_type = 'ABONO'
  ),
  row_orders AS (
    SELECT a.source, a.ref, po.order_id, po.applied, 1 AS priority
    FROM ${rows} a
    CROSS JOIN LATERAL unnest(a.tx_ids) AS x(tx_id)
    JOIN paid_orders po ON po.tx_id = x.tx_id
    UNION ALL
    SELECT a.source, a.ref, l.order_id, NULL, 2
    FROM ${rows} a
    CROSS JOIN LATERAL unnest(a.return_ids) AS y(return_id)
    JOIN customer_loan_returns r ON r.id = y.return_id
    JOIN customer_loans l ON l.id = r.customer_loan_id
    WHERE l.order_id IS NOT NULL
    UNION ALL
    SELECT a.source, a.ref, a.order_id, NULL, 3
    FROM ${rows} a
    WHERE a.order_id IS NOT NULL
  ),
  related AS (
    SELECT ro.source, ro.ref,
           jsonb_agg(jsonb_build_object(
             'order_id', ord.id,
             'order_number', ord.order_number,
             'applied', ro.applied,
             'kind', CASE ro.priority WHEN 1 THEN 'PAGO' WHEN 2 THEN 'ENVASE' ELSE 'ENTREGA' END
           ) ORDER BY ro.priority, ord.id) AS related_orders,
           string_agg(ord.order_number::text, ' ') AS order_numbers
    FROM (
      SELECT source, ref, order_id, ROUND(SUM(applied)::numeric, 2)::float AS applied, MIN(priority) AS priority
      FROM row_orders
      GROUP BY source, ref, order_id
    ) ro
    JOIN orders ord ON ord.id = ro.order_id
    GROUP BY ro.source, ro.ref
  )
`;

module.exports = {
  LIMA_TZ,
  dateRange,
  COLLECTION_ACTIVITY_CTE,
  relatedOrdersCte
};
