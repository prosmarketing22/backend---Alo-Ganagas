/**
 * TODO LO COBRADO Y RECIBIDO DE CLIENTES (fragmentos SQL compartidos)
 *
 * Una fila por VISITA: el cobro de dinero y el recojo de balones/bidones que un mismo repartidor
 * registra para un mismo cliente en la misma pasada salen juntos, aunque se hayan grabado en
 * registros separados. Movimientos que componen una visita:
 *  - OPERATION: operación CD- (cobro y devolución unificados, del repartidor o de Gerencia/Base)
 *  - LEGACY: cobros y devoluciones de otros flujos (sin operación CD-): cobro de crédito anterior,
 *    cobro de deuda o devolución al entregar un pedido. El flujo anterior del APK graba el cobro y
 *    la devolución por separado, con segundos o pocos minutos de diferencia.
 * Dos movimientos del mismo cliente y del mismo usuario pertenecen a la misma visita si entre uno
 * y el siguiente pasan VISIT_GAP_MINUTES o menos (en producción, los pares cobro↔recojo quedan
 * dentro de 10 min y el siguiente movimiento aparece recién después de 30 min).
 * Cada movimiento se filtra por fecha antes de agrupar: los totales por periodo son exactamente
 * los mismos que los de la caja y el reporte de Gerencia.
 *
 * Lo usan la pestaña Pagados de Gerencia/Base (collectionStaffModel.listOperations) y el
 * Historial de Pagos del repartidor (collectionHistoryModel).
 */

const LIMA_TZ = 'America/Lima';
const VISIT_GAP_MINUTES = 10;

const dateRange = (column) => `
  ($1::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date >= $1::date)
  AND ($2::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date <= $2::date)
`;

/** El pago mixto guardado como arreglo [{ method, amount }] (cualquier otro valor = vacío) */
const mixedArray = (methodCol, detailsCol) => `
  CASE WHEN ${methodCol} = 'MIXTO' AND jsonb_typeof(${detailsCol}) = 'array' THEN ${detailsCol} ELSE '[]'::jsonb END
`;

/**
 * Deja disponible el CTE `activity` (una fila por visita).
 * Parámetros: $1 desde, $2 hasta (YYYY-MM-DD o NULL), $3 usuario que cobró / recogió (NULL = todos).
 * Columnas principales:
 *  - source: OPERATION si la visita incluye una operación CD-, si no LEGACY
 *  - ref: id de la primera operación CD- o 'L-cliente-usuario-instante' (único por visita)
 *  - operation_number / operation_numbers: Nº de cobro CD- (la primera / todas)
 *  - moved_at: último movimiento de la visita; first_moved_at: el primero
 *  - amount, payment_method (MIXTO si se usó más de un método) y mixed_payment_details por método
 *  - debt_after: deuda que quedó después del último cobro de la visita
 *  - balloons_after / bidons_after: envases pendientes que guardó la operación CD- cuando es el
 *    último movimiento de la visita (si no, NULL: ver containersAfterJoin)
 *  - tx_ids / return_ids: abonos y devoluciones de la visita (para enlazar sus pedidos)
 *  - parts / parts_count: movimientos que componen la visita (solo datos no sensibles)
 */
const COLLECTION_ACTIVITY_CTE = `
  moves AS (
    SELECT 'OPERATION'::text AS kind, 'O' || o.id AS move_key, o.id AS op_id, o.operation_number::text AS operation_number,
           NULL::int AS order_id, o.customer_id, o.collected_by AS user_id, o.user_id_registration AS registered_by,
           o.date_time_registration AS moved_at, o.amount::float AS amount, o.payment_method::text AS payment_method,
           o.mixed_payment_details, o.debt_after::float AS debt_after,
           o.balloons_returned::int AS balloons_returned, o.bidons_returned::int AS bidons_returned,
           o.balloons_after::int AS balloons_after, o.bidons_after::int AS bidons_after,
           o.voucher_path::text AS voucher_path, o.notes::text AS notes, w.name::text AS warehouse_name,
           FALSE AS on_delivery,
           ARRAY_REMOVE(ARRAY[o.credit_transaction_id], NULL)::int[] AS tx_ids,
           ARRAY(
             SELECT r.id FROM customer_loan_returns r
             WHERE r.collection_operation_id = o.id AND r.status = 'active'
           )::int[] AS return_ids
    FROM customer_collection_operations o
    LEFT JOIN warehouses w ON w.id = o.warehouse_id
    WHERE o.status = 'active' AND ${dateRange('o.date_time_registration')}
      AND ($3::int IS NULL OR o.collected_by = $3)
    UNION ALL
    SELECT 'LEGACY', 'T' || t.id, NULL, NULL,
           t.order_id, t.customer_id, t.collected_by, t.user_id_registration,
           t.collection_date, t.amount::float, t.payment_method::text,
           NULL::jsonb, t.new_debt::float,
           0, 0, NULL::int, NULL::int,
           t.voucher_path::text, NULL::text, NULL::text,
           FALSE,
           ARRAY[t.id]::int[], '{}'::int[]
    FROM customer_credit_transactions t
    WHERE t.transaction_type = 'ABONO' AND t.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL') AND t.status = 'active'
      AND t.collection_operation_id IS NULL AND ${dateRange('t.collection_date')}
      AND ($3::int IS NULL OR t.collected_by = $3)
    UNION ALL
    SELECT 'LEGACY', 'R' || r.id, NULL, NULL,
           NULL, r.customer_id, r.returned_by, r.user_id_registration,
           r.date_time_registration, 0::float, NULL::text,
           NULL::jsonb, NULL::float,
           CASE WHEN l.container_type = 'BALON_GAS' THEN r.quantity_returned ELSE 0 END,
           CASE WHEN l.container_type = 'BIDON_AGUA' THEN r.quantity_returned ELSE 0 END,
           NULL::int, NULL::int,
           NULL::text, r.notes::text, NULL::text,
           COALESCE(r.notes ILIKE '%entrega%', FALSE),
           '{}'::int[], ARRAY[r.id]::int[]
    FROM customer_loan_returns r
    JOIN customer_loans l ON l.id = r.customer_loan_id
    WHERE r.status = 'active' AND l.debt_type = 'NOS_DEBEN'
      AND r.collection_operation_id IS NULL AND ${dateRange('r.date_time_registration')}
      AND ($3::int IS NULL OR r.returned_by = $3)
  ),
  visit_marks AS (
    SELECT m.*, COALESCE(m.user_id, 0) AS user_key,
           CASE WHEN m.moved_at - LAG(m.moved_at) OVER w <= INTERVAL '${VISIT_GAP_MINUTES} minutes' THEN 0 ELSE 1 END AS starts_visit
    FROM moves m
    WINDOW w AS (PARTITION BY m.customer_id, COALESCE(m.user_id, 0) ORDER BY m.moved_at, m.move_key)
  ),
  visit_moves AS (
    SELECT v.*,
           SUM(v.starts_visit) OVER (
             PARTITION BY v.customer_id, v.user_key ORDER BY v.moved_at, v.move_key ROWS UNBOUNDED PRECEDING
           ) AS visit_no
    FROM visit_marks v
  ),
  visit_methods AS (
    SELECT v.customer_id, v.user_key, v.visit_no, p.method, ROUND(SUM(p.amount)::numeric, 2) AS amount
    FROM visit_moves v
    CROSS JOIN LATERAL (
      SELECT d->>'method' AS method, (d->>'amount')::numeric AS amount
      FROM jsonb_array_elements(${mixedArray('v.payment_method', 'v.mixed_payment_details')}) d
      UNION ALL
      SELECT v.payment_method, v.amount::numeric
      WHERE jsonb_array_length(${mixedArray('v.payment_method', 'v.mixed_payment_details')}) = 0
    ) p
    WHERE v.amount > 0
    GROUP BY v.customer_id, v.user_key, v.visit_no, p.method
  ),
  visit_payment AS (
    SELECT customer_id, user_key, visit_no,
           CASE WHEN COUNT(*) = 1 THEN MAX(method) ELSE 'MIXTO' END AS payment_method,
           CASE WHEN COUNT(*) > 1
             THEN jsonb_agg(jsonb_build_object('method', method, 'amount', amount) ORDER BY amount DESC, method)
           END AS mixed_payment_details
    FROM visit_methods
    GROUP BY customer_id, user_key, visit_no
  ),
  visit_links AS (
    SELECT v.customer_id, v.user_key, v.visit_no,
           COALESCE(ARRAY_AGG(x.id ORDER BY x.id) FILTER (WHERE x.k = 'T'), '{}')::int[] AS tx_ids,
           COALESCE(ARRAY_AGG(x.id ORDER BY x.id) FILTER (WHERE x.k = 'R'), '{}')::int[] AS return_ids
    FROM visit_moves v
    CROSS JOIN LATERAL (
      SELECT 'T' AS k, unnest(v.tx_ids) AS id
      UNION ALL
      SELECT 'R', unnest(v.return_ids)
    ) x
    GROUP BY v.customer_id, v.user_key, v.visit_no
  ),
  visits AS (
    SELECT v.customer_id, v.user_key, v.visit_no,
           CASE WHEN BOOL_OR(v.kind = 'OPERATION') THEN 'OPERATION' ELSE 'LEGACY' END AS source,
           COALESCE(
             MIN(v.op_id)::text,
             'L-' || v.customer_id || '-' || v.user_key || '-' || FLOOR(EXTRACT(EPOCH FROM MIN(v.moved_at)) * 1000000)::bigint
           ) AS ref,
           (ARRAY_AGG(v.operation_number ORDER BY v.moved_at, v.move_key) FILTER (WHERE v.operation_number IS NOT NULL))[1] AS operation_number,
           COALESCE(ARRAY_AGG(v.operation_number ORDER BY v.moved_at, v.move_key) FILTER (WHERE v.operation_number IS NOT NULL), '{}')::text[] AS operation_numbers,
           MAX(v.order_id) AS order_id,
           MAX(v.user_id) AS user_id,
           MAX(v.registered_by) AS registered_by,
           MAX(v.moved_at) AS moved_at,
           MIN(v.moved_at) AS first_moved_at,
           ROUND(COALESCE(SUM(v.amount), 0)::numeric, 2)::float AS amount,
           (ARRAY_AGG(v.debt_after ORDER BY v.moved_at DESC, v.move_key DESC) FILTER (WHERE v.debt_after IS NOT NULL))[1] AS debt_after,
           COALESCE(SUM(v.balloons_returned), 0)::int AS balloons_returned,
           COALESCE(SUM(v.bidons_returned), 0)::int AS bidons_returned,
           (ARRAY_AGG(v.balloons_after ORDER BY v.moved_at DESC, v.move_key DESC))[1] AS balloons_after,
           (ARRAY_AGG(v.bidons_after ORDER BY v.moved_at DESC, v.move_key DESC))[1] AS bidons_after,
           MAX(v.voucher_path) AS voucher_path,
           STRING_AGG(DISTINCT v.notes, ' · ') AS notes,
           MAX(v.warehouse_name) AS warehouse_name,
           BOOL_OR(v.on_delivery) AS returned_on_delivery,
           COUNT(*)::int AS parts_count,
           jsonb_agg(jsonb_build_object(
             'source', v.kind,
             'operation_number', v.operation_number,
             'moved_at', v.moved_at,
             'amount', v.amount,
             'payment_method', CASE WHEN v.amount > 0 THEN v.payment_method END,
             'mixed_payment_details', CASE WHEN v.amount > 0 AND v.payment_method = 'MIXTO' THEN (
               SELECT jsonb_agg(jsonb_build_object('method', d->>'method', 'amount', (d->>'amount')::numeric))
               FROM jsonb_array_elements(${mixedArray('v.payment_method', 'v.mixed_payment_details')}) d
             ) END,
             'balloons_returned', v.balloons_returned,
             'bidons_returned', v.bidons_returned,
             'with_order', v.order_id IS NOT NULL,
             'on_delivery', v.on_delivery
           ) ORDER BY v.moved_at, v.move_key) AS parts
    FROM visit_moves v
    GROUP BY v.customer_id, v.user_key, v.visit_no
  ),
  activity AS (
    SELECT vi.source, vi.ref, vi.operation_number, vi.operation_numbers, vi.order_id, vi.customer_id, vi.user_id,
           vi.registered_by, vi.moved_at, vi.first_moved_at, vi.amount,
           CASE WHEN vi.amount > 0 THEN vp.payment_method END AS payment_method,
           CASE WHEN vi.amount > 0 THEN vp.mixed_payment_details END AS mixed_payment_details,
           vi.debt_after, vi.balloons_returned, vi.bidons_returned, vi.balloons_after, vi.bidons_after,
           vi.voucher_path, vi.notes, vi.warehouse_name, vi.returned_on_delivery,
           COALESCE(vl.tx_ids, '{}')::int[] AS tx_ids,
           COALESCE(vl.return_ids, '{}')::int[] AS return_ids,
           vi.parts_count, vi.parts
    FROM visits vi
    LEFT JOIN visit_payment vp USING (customer_id, user_key, visit_no)
    LEFT JOIN visit_links vl USING (customer_id, user_key, visit_no)
  )
`;

/**
 * Envases que el cliente quedó debiendo al terminar la visita (`alias`.moved_at), para las visitas
 * sin ese dato guardado (registros de otros flujos). Se reconstruye con el libro de préstamos
 * NOS_DEBEN: prestado hasta ese instante − devuelto hasta ese instante. Coincide con el saldo que
 * guardan las operaciones CD-.
 * Uso: `FROM page f ${containersAfterJoin('f')}` → columnas pend.balloons / pend.bidons.
 */
const containersAfterJoin = (alias) => `
  LEFT JOIN LATERAL (
    SELECT GREATEST(COALESCE(SUM(x.qty) FILTER (WHERE x.container_type = 'BALON_GAS'), 0), 0)::int AS balloons,
           GREATEST(COALESCE(SUM(x.qty) FILTER (WHERE x.container_type = 'BIDON_AGUA'), 0), 0)::int AS bidons
    FROM (
      SELECT l.container_type::text AS container_type, l.quantity AS qty
      FROM customer_loans l
      WHERE l.customer_id = ${alias}.customer_id AND l.debt_type = 'NOS_DEBEN' AND l.status IN (1, 2, 3)
        AND l.date_time_register <= ${alias}.moved_at
      UNION ALL
      SELECT l.container_type::text, -r.quantity_returned
      FROM customer_loan_returns r
      JOIN customer_loans l ON l.id = r.customer_loan_id
      WHERE l.customer_id = ${alias}.customer_id AND l.debt_type = 'NOS_DEBEN' AND l.status IN (1, 2, 3)
        AND r.status = 'active' AND r.date_time_registration <= ${alias}.moved_at
    ) x
  ) pend ON TRUE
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
  VISIT_GAP_MINUTES,
  dateRange,
  COLLECTION_ACTIVITY_CTE,
  containersAfterJoin,
  relatedOrdersCte
};
