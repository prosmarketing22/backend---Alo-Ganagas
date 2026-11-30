const pool = require('../config/db');
const {
  PENDING_LOANS_CTE,
  getAllowedMethods,
  legacyOriginLabel
} = require('./collectionOperationModel');

/**
 * CRÉDITOS Y COBROS — vista unificada de Gerencia y Base
 *
 * Misma lógica que el cobro y devolución del repartidor (collectionOperationModel), con la vista de
 * todos los clientes: deuda en soles, balones vacíos y bidones vacíos pendientes, estado de la deuda,
 * historial completo (deudas, cobros, préstamos y devoluciones) y todo lo cobrado/recibido (Pagados).
 * El registro usa collectionOperationModel.registerOperation(..., { staff: true }).
 */

const LIMA_TZ = 'America/Lima';
const TODAY = `(NOW() AT TIME ZONE '${LIMA_TZ}')::date`;
/** Días antes del vencimiento en los que la deuda se marca "por vencer" */
const DUE_SOON_DAYS = 3;

const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const toInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isValidDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
const pageParams = (page, limit, { min = 6, max = 60, fallback = 24 } = {}) => {
  const size = Math.min(max, Math.max(min, parseInt(limit, 10) || fallback));
  const current = Math.max(1, parseInt(page, 10) || 1);
  return { page: current, limit: size, offset: (current - 1) * size };
};
const searchTerm = (search) => (typeof search === 'string' ? search.trim().slice(0, 80) : '');

/**
 * Estado de la deuda del cliente (requiere el alias `c` = customers). La deuda actual se atribuye a
 * los cargos más recientes (FIFO, igual que OVERDUE_DEBT_JOIN y orderModel.CREDIT_STATUS_JOIN):
 *   overdue_debt     → lo pendiente de cargos ya vencidos
 *   next_due_date    → vencimiento más cercano de lo que aún no vence
 */
const DEBT_STATUS_JOIN = `
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(x.pending) FILTER (WHERE x.due_date < ${TODAY}), 0) AS overdue_debt,
      MIN(x.due_date) FILTER (WHERE x.due_date < ${TODAY} AND x.pending > 0) AS oldest_overdue_due_date,
      MIN(x.due_date) FILTER (WHERE x.due_date >= ${TODAY} AND x.pending > 0) AS next_due_date
    FROM (
      SELECT t.due_date,
             LEAST(t.amount, GREATEST(c.pending_debt - COALESCE(SUM(t.amount) OVER (
               ORDER BY t.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ), 0), 0)) AS pending
      FROM customer_credit_transactions t
      WHERE t.customer_id = c.id
        AND t.transaction_type = 'CARGO'
        AND t.status = 'active'
        AND c.pending_debt > 0
    ) x
  ) ds ON TRUE
`;

const ASSIGNMENT_JOIN = `
  LEFT JOIN LATERAL (
    SELECT a.id, a.assigned_to
    FROM credit_collection_assignments a
    WHERE a.customer_id = c.id AND a.status = 'PENDIENTE'
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
    ORDER BY a.assigned_at DESC
    LIMIT 1
  ) asg ON TRUE
  LEFT JOIN users asg_user ON asg_user.id = asg.assigned_to
`;

const CUSTOMER_COLUMNS = `
  c.id, u.full_name, u.phone, u.email, c.dni, c.address, c.district, c.reference,
  c.pending_debt::float AS pending_debt, c.credit_limit::float AS credit_limit, c.credit_days,
  c.payment_behavior,
  ds.overdue_debt::float AS overdue_debt,
  to_char(ds.oldest_overdue_due_date, 'YYYY-MM-DD') AS oldest_overdue_due_date,
  to_char(ds.next_due_date, 'YYYY-MM-DD') AS next_due_date,
  (ds.next_due_date - ${TODAY})::int AS days_to_due,
  COALESCE(pl.balloons, 0) AS balloons_pending, COALESCE(pl.bidons, 0) AS bidons_pending,
  asg.id AS assignment_id, asg.assigned_to, asg_user.full_name AS assigned_to_name
`;

const CUSTOMER_FROM = `
  FROM customers c
  JOIN users u ON u.id = c.user_id
  LEFT JOIN pending_loans pl ON pl.customer_id = c.id
  ${DEBT_STATUS_JOIN}
  ${ASSIGNMENT_JOIN}
`;

/** Algo pendiente: deuda en soles o envases por devolver */
const HAS_PENDING = '(c.pending_debt > 0 OR pl.customer_id IS NOT NULL)';

const FILTERS = {
  ALL: HAS_PENDING,
  DEBT: 'c.pending_debt > 0',
  OVERDUE: 'ds.overdue_debt > 0',
  DUE_SOON: `c.pending_debt > 0 AND ds.overdue_debt = 0 AND ds.next_due_date <= ${TODAY} + ${DUE_SOON_DAYS}`,
  BALLOONS: 'COALESCE(pl.balloons, 0) > 0',
  BIDONS: 'COALESCE(pl.bidons, 0) > 0',
  RISK: `c.payment_behavior = 'RIESGO' AND ${HAS_PENDING}`,
  ASSIGNED: `asg.assigned_to IS NOT NULL AND ${HAS_PENDING}`
};

/**
 * VENCIDA (tiene cargos vencidos) · POR_VENCER (vence en ≤ 3 días) · AL_DIA (debe, aún no vence)
 * · SIN_DEUDA (solo debe envases)
 */
const debtStatus = (row) => {
  if (!(row.pending_debt > 0)) return 'SIN_DEUDA';
  if (row.overdue_debt > 0) return 'VENCIDA';
  if (row.days_to_due !== null && row.days_to_due !== undefined && row.days_to_due <= DUE_SOON_DAYS) return 'POR_VENCER';
  return 'AL_DIA';
};

const withStatus = (row) => ({ ...row, debt_status: debtStatus(row) });

// ============================================================
// Pendientes: clientes con deuda o envases por devolver
// ============================================================

const listCustomers = async ({ search, filter, page, limit } = {}) => {
  const filterKey = FILTERS[filter] ? filter : 'ALL';
  const paging = pageParams(page, limit);
  const params = [];
  let searchSql = '';
  const term = searchTerm(search);
  if (term) {
    params.push(`%${term}%`);
    searchSql = `AND (u.full_name ILIKE $1 OR u.phone ILIKE $1 OR u.email ILIKE $1 OR c.address ILIKE $1
                      OR c.district ILIKE $1 OR c.reference ILIKE $1 OR c.dni ILIKE $1)`;
  }
  const where = `WHERE c.status = 'active' AND ${FILTERS[filterKey]} ${searchSql}`;

  const [rows, totals, kpis] = await Promise.all([
    pool.query(`
      WITH ${PENDING_LOANS_CTE}
      SELECT ${CUSTOMER_COLUMNS}
      ${CUSTOMER_FROM}
      ${where}
      ORDER BY ds.overdue_debt DESC, c.pending_debt DESC,
               (COALESCE(pl.balloons, 0) + COALESCE(pl.bidons, 0)) DESC, u.full_name
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, paging.limit, paging.offset]),
    pool.query(`
      WITH ${PENDING_LOANS_CTE}
      SELECT COUNT(*)::int AS customers,
             COALESCE(SUM(c.pending_debt), 0)::float AS debt,
             COALESCE(SUM(pl.balloons), 0)::int AS balloons,
             COALESCE(SUM(pl.bidons), 0)::int AS bidons
      ${CUSTOMER_FROM}
      ${where}
    `, params),
    getKpis()
  ]);

  const total = totals.rows[0].customers;
  return {
    customers: rows.rows.map(withStatus),
    summary: totals.rows[0],
    kpis,
    filter: filterKey,
    pagination: { page: paging.page, limit: paging.limit, total, totalPages: Math.max(1, Math.ceil(total / paging.limit)) }
  };
};

/** Indicadores generales (no dependen de la búsqueda ni del filtro) */
const getKpis = async () => {
  const { rows } = await pool.query(`
    WITH ${PENDING_LOANS_CTE}
    SELECT
      COALESCE(SUM(c.pending_debt) FILTER (WHERE c.pending_debt > 0), 0)::float AS debt,
      COUNT(*) FILTER (WHERE c.pending_debt > 0)::int AS debt_customers,
      COALESCE(SUM(ds.overdue_debt), 0)::float AS overdue_debt,
      COUNT(*) FILTER (WHERE ds.overdue_debt > 0)::int AS overdue_customers,
      COUNT(*) FILTER (WHERE c.credit_limit > 0)::int AS credit_customers,
      COUNT(*) FILTER (WHERE c.credit_limit > 0 AND c.pending_debt > 0)::int AS credit_customers_with_debt,
      COALESCE(SUM(pl.balloons), 0)::int AS balloons,
      COUNT(*) FILTER (WHERE pl.balloons > 0)::int AS balloon_customers,
      COALESCE(SUM(pl.bidons), 0)::int AS bidons,
      COUNT(*) FILTER (WHERE pl.bidons > 0)::int AS bidon_customers
    FROM customers c
    LEFT JOIN pending_loans pl ON pl.customer_id = c.id
    ${DEBT_STATUS_JOIN}
    WHERE c.status = 'active'
  `);
  return rows[0];
};

/** Datos frescos del cliente para el formulario unificado (Gerencia/Base). */
const getCustomer = async (customerId) => {
  const id = toInt(customerId);
  if (!id) throw httpError(400, 'Cliente inválido');
  const { rows } = await pool.query(`
    WITH ${PENDING_LOANS_CTE}
    SELECT ${CUSTOMER_COLUMNS}
    ${CUSTOMER_FROM}
    WHERE c.id = $1
  `, [id]);
  if (!rows[0]) throw httpError(404, 'Cliente no encontrado');

  const [deliverymen, warehouses, methods, lastOps] = await Promise.all([
    pool.query(`
      SELECT u.id, u.full_name,
             EXISTS (
               SELECT 1 FROM cash_registers cr
               WHERE cr.user_id = u.id AND cr.register_status = 'ABIERTA' AND cr.status = 'active'
             ) AS has_open_register
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'REPARTIDOR' AND u.status = 'active'
      ORDER BY u.full_name
    `),
    pool.query(`SELECT id, name, is_main FROM warehouses WHERE status = 'active' ORDER BY is_main DESC NULLS LAST, name`),
    getAllowedMethods(),
    pool.query(`
      SELECT o.operation_number, o.date_time_registration, o.amount::float AS amount, o.payment_method,
             o.balloons_returned, o.bidons_returned, u.full_name AS collected_by_name
      FROM customer_collection_operations o
      JOIN users u ON u.id = o.collected_by
      WHERE o.customer_id = $1 AND o.status = 'active'
      ORDER BY o.date_time_registration DESC
      LIMIT 3
    `, [id])
  ]);

  return {
    customer: withStatus(rows[0]),
    deliverymen: deliverymen.rows,
    warehouses: warehouses.rows,
    payment_methods: methods,
    last_operations: lastOps.rows
  };
};

// ============================================================
// Ver detalle: historial de deudas, cobros, préstamos y devoluciones
// ============================================================

const HISTORY_KINDS = {
  ALL: 'TRUE',
  DEBT: "kind = 'DEBT'",
  PAYMENT: "kind = 'PAYMENT'",
  CONTAINERS: "kind IN ('LOAN', 'RETURN')"
};

const getCustomerHistory = async (customerId, { kind, page, limit } = {}) => {
  const id = toInt(customerId);
  if (!id) throw httpError(400, 'Cliente inválido');
  const kindKey = HISTORY_KINDS[kind] ? kind : 'ALL';
  const paging = pageParams(page, limit, { min: 10, max: 100, fallback: 30 });

  const [events, credit, loans] = await Promise.all([
    pool.query(`
      WITH cust AS (SELECT pending_debt FROM customers WHERE id = $1),
      credit AS (
        -- Lo que sigue pendiente de cada cargo (FIFO: la deuda actual pertenece a los cargos más recientes)
        SELECT t.*,
               CASE WHEN t.transaction_type = 'CARGO' THEN
                 LEAST(t.amount, GREATEST((SELECT pending_debt FROM cust) - COALESCE(SUM(t.amount) FILTER (WHERE t.transaction_type = 'CARGO') OVER (
                   ORDER BY t.id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                 ), 0), 0))
               END AS charge_pending
        FROM customer_credit_transactions t
        WHERE t.customer_id = $1 AND t.status = 'active'
      ),
      events AS (
        SELECT CASE WHEN cr.transaction_type = 'CARGO' THEN 'DEBT' ELSE 'PAYMENT' END AS kind,
               'C' || cr.id AS key, cr.date_time_registration AS at, cr.id AS sort_id,
               cr.origin::text AS origin, cr.amount::float AS amount,
               cr.previous_debt::float AS previous_debt, cr.new_debt::float AS new_debt,
               cr.payment_method::text AS payment_method, cr.voucher_path::text AS voucher_path,
               cr.description::text AS description, to_char(cr.due_date, 'YYYY-MM-DD') AS due_date,
               cr.charge_pending::float AS charge_pending,
               o.order_number::text AS order_number, col.full_name::text AS actor_name,
               reg.full_name::text AS registered_by_name, op.operation_number::text AS operation_number,
               NULL::text AS container_type, NULL::int AS quantity, NULL::text AS warehouse_name
        FROM credit cr
        LEFT JOIN orders o ON o.id = cr.order_id
        LEFT JOIN users col ON col.id = cr.collected_by
        LEFT JOIN users reg ON reg.id = cr.user_id_registration
        LEFT JOIN customer_collection_operations op ON op.id = cr.collection_operation_id
        UNION ALL
        SELECT 'LOAN', 'L' || l.id, COALESCE(l.loan_date, l.date_time_register), l.id,
               NULL, NULL, NULL, NULL, NULL, NULL, l.notes::text, NULL, NULL,
               o.order_number, NULL, reg.full_name, NULL,
               l.container_type::text, l.quantity, w.name
        FROM customer_loans l
        LEFT JOIN orders o ON o.id = l.order_id
        LEFT JOIN users reg ON reg.id = l.user_id_register
        LEFT JOIN warehouses w ON w.id = l.warehouse_id
        WHERE l.customer_id = $1 AND l.debt_type = 'NOS_DEBEN' AND l.status IN (1, 2, 3)
        UNION ALL
        -- Una devolución que toca varios préstamos se muestra como un solo movimiento
        SELECT 'RETURN', 'R' || MIN(r.id), r.date_time_registration, MIN(r.id),
               NULL, NULL, NULL, NULL, NULL, NULL, MAX(r.notes), NULL, NULL,
               NULL, ret.full_name, reg.full_name, op.operation_number,
               l.container_type::text, SUM(r.quantity_returned)::int, w.name
        FROM customer_loan_returns r
        JOIN customer_loans l ON l.id = r.customer_loan_id
        LEFT JOIN users ret ON ret.id = r.returned_by
        LEFT JOIN users reg ON reg.id = r.user_id_registration
        LEFT JOIN customer_collection_operations op ON op.id = r.collection_operation_id
        LEFT JOIN warehouses w ON w.id = r.warehouse_id
        WHERE r.customer_id = $1 AND r.status = 'active' AND l.debt_type = 'NOS_DEBEN'
        GROUP BY r.date_time_registration, l.container_type, ret.full_name, reg.full_name,
                 op.operation_number, w.name, r.collection_operation_id
      )
      SELECT e.*, (e.due_date::date < ${TODAY}) AS is_overdue, COUNT(*) OVER()::int AS total_rows
      FROM events e
      WHERE ${HISTORY_KINDS[kindKey]}
      ORDER BY e.at DESC, e.sort_id DESC
      LIMIT $2 OFFSET $3
    `, [id, paging.limit, paging.offset]),
    pool.query(`
      SELECT
        COALESCE(SUM(amount) FILTER (WHERE transaction_type = 'CARGO'), 0)::float AS total_charged,
        COALESCE(SUM(amount) FILTER (WHERE transaction_type = 'ABONO'), 0)::float AS total_paid,
        COUNT(*) FILTER (WHERE transaction_type = 'CARGO')::int AS charges,
        COUNT(*) FILTER (WHERE transaction_type = 'ABONO' AND origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL'))::int AS payments,
        MAX(collection_date) FILTER (WHERE transaction_type = 'ABONO' AND origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL')) AS last_payment_at
      FROM customer_credit_transactions
      WHERE customer_id = $1 AND status = 'active'
    `, [id]),
    pool.query(`
      SELECT container_type,
             COALESCE(SUM(quantity), 0)::int AS lent,
             COALESCE(SUM(quantity_returned), 0)::int AS returned
      FROM customer_loans
      WHERE customer_id = $1 AND debt_type = 'NOS_DEBEN' AND status IN (1, 2, 3)
      GROUP BY container_type
    `, [id])
  ]);

  const containers = { BALON_GAS: { lent: 0, returned: 0 }, BIDON_AGUA: { lent: 0, returned: 0 } };
  loans.rows.forEach((r) => { if (containers[r.container_type]) containers[r.container_type] = { lent: r.lent, returned: r.returned }; });
  const total = events.rows[0]?.total_rows || 0;

  return {
    kind: kindKey,
    events: events.rows.map(({ total_rows, ...row }) => row),
    totals: { ...credit.rows[0], containers },
    pagination: { page: paging.page, limit: paging.limit, total, totalPages: Math.max(1, Math.ceil(total / paging.limit)) }
  };
};

// ============================================================
// Pagados: todo lo cobrado y recibido (operaciones CD- y registros de otros flujos)
// ============================================================

const dateRange = (column) => `
  ($1::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date >= $1::date)
  AND ($2::date IS NULL OR (${column} AT TIME ZONE '${LIMA_TZ}')::date <= $2::date)
`;

const OPERATION_TYPES = {
  ALL: 'TRUE',
  MONEY: 'a.amount > 0',
  BALLOONS: 'a.balloons_returned > 0',
  BIDONS: 'a.bidons_returned > 0'
};

/**
 * Filas de "Pagados" con la misma forma para las dos fuentes:
 *  - OPERATION: operación CD- (cobro y devolución unificados, del repartidor o de Gerencia/Base)
 *  - LEGACY: cobros y devoluciones de otros flujos (sin operación CD-), agrupados por cliente,
 *    usuario e instante de la transacción, igual que la pestaña Pagados del repartidor.
 * Parámetros: $1 desde, $2 hasta, $3 repartidor, $4 búsqueda (patrón ILIKE o NULL).
 */
const OPERATIONS_CTE = (typeKey) => `
  ops AS (
    SELECT 'OPERATION'::text AS source, o.id::text AS ref, o.operation_number::text AS operation_number,
           NULL::int AS order_id, o.customer_id, o.collected_by AS user_id, o.user_id_registration AS registered_by,
           o.date_time_registration AS moved_at, o.amount::float AS amount, o.payment_method::text AS payment_method,
           o.mixed_payment_details, o.debt_after::float AS debt_after,
           o.balloons_returned, o.bidons_returned, o.balloons_after, o.bidons_after,
           o.voucher_path::text AS voucher_path, o.notes::text AS notes, w.name::text AS warehouse_name,
           FALSE AS returned_on_delivery
    FROM customer_collection_operations o
    LEFT JOIN warehouses w ON w.id = o.warehouse_id
    WHERE o.status = 'active' AND ${dateRange('o.date_time_registration')}
      AND ($3::int IS NULL OR o.collected_by = $3)
  ),
  legacy_moves AS (
    SELECT t.customer_id, t.collection_date AS moved_at, t.collected_by AS user_id, t.user_id_registration AS registered_by,
           t.amount, t.payment_method::text AS payment_method, t.new_debt, t.order_id, t.voucher_path::text AS voucher_path,
           NULL::text AS container_type, 0 AS quantity, NULL::text AS notes
    FROM customer_credit_transactions t
    WHERE t.transaction_type = 'ABONO' AND t.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL') AND t.status = 'active'
      AND t.collection_operation_id IS NULL AND ${dateRange('t.collection_date')}
      AND ($3::int IS NULL OR t.collected_by = $3)
    UNION ALL
    SELECT r.customer_id, r.date_time_registration, r.returned_by, r.user_id_registration,
           NULL, NULL, NULL, NULL, NULL, l.container_type::text, r.quantity_returned, r.notes::text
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
           COALESCE(BOOL_OR(notes ILIKE '%entrega%'), FALSE) AS returned_on_delivery
    FROM legacy_moves
    GROUP BY customer_id, user_id, moved_at
  ),
  filtered AS (
    SELECT a.*
    FROM (SELECT * FROM ops UNION ALL SELECT * FROM legacy) a
    JOIN customers c ON c.id = a.customer_id
    JOIN users cu ON cu.id = c.user_id
    WHERE ${OPERATION_TYPES[typeKey]}
      AND ($4::text IS NULL OR cu.full_name ILIKE $4 OR cu.phone ILIKE $4 OR c.address ILIKE $4
           OR c.district ILIKE $4 OR c.dni ILIKE $4)
  )
`;

const listOperations = async (filters = {}) => {
  const from = isValidDate(filters.date_from) ? filters.date_from : null;
  const to = isValidDate(filters.date_to) ? filters.date_to : null;
  const userId = toInt(filters.user_id);
  const typeKey = OPERATION_TYPES[filters.type] ? filters.type : 'ALL';
  const term = searchTerm(filters.search);
  const paging = pageParams(filters.page, filters.limit, { min: 10, max: 100, fallback: 30 });
  const params = [from, to, userId, term ? `%${term}%` : null];
  const cte = OPERATIONS_CTE(typeKey);

  const [rows, totals, byMethod, byUser] = await Promise.all([
    pool.query(`
      WITH ${cte}
      SELECT f.source, f.ref, f.operation_number, f.order_id, f.customer_id, f.user_id, f.moved_at,
             f.amount, f.payment_method, f.mixed_payment_details, f.debt_after,
             f.balloons_returned, f.bidons_returned, f.balloons_after, f.bidons_after,
             f.voucher_path, f.notes, f.warehouse_name, f.returned_on_delivery,
             ord.order_number, cu.full_name AS customer_name, cu.phone AS customer_phone,
             c.address AS customer_address, c.district AS customer_district,
             us.full_name AS user_name, rg.full_name AS registered_by_name, (f.registered_by IS DISTINCT FROM f.user_id) AS registered_by_other,
             COUNT(*) OVER()::int AS total_rows
      FROM filtered f
      JOIN customers c ON c.id = f.customer_id
      JOIN users cu ON cu.id = c.user_id
      LEFT JOIN users us ON us.id = f.user_id
      LEFT JOIN users rg ON rg.id = f.registered_by
      LEFT JOIN orders ord ON ord.id = f.order_id
      ORDER BY f.moved_at DESC, f.ref DESC
      LIMIT $5 OFFSET $6
    `, [...params, paging.limit, paging.offset]),
    pool.query(`
      WITH ${cte}
      SELECT COUNT(*)::int AS records,
             COUNT(*) FILTER (WHERE amount > 0)::int AS collections,
             COALESCE(SUM(amount), 0)::float AS amount,
             COUNT(DISTINCT customer_id) FILTER (WHERE amount > 0)::int AS money_customers,
             COALESCE(SUM(balloons_returned), 0)::int AS balloons,
             COUNT(DISTINCT customer_id) FILTER (WHERE balloons_returned > 0)::int AS balloon_customers,
             COALESCE(SUM(bidons_returned), 0)::int AS bidons,
             COUNT(DISTINCT customer_id) FILTER (WHERE bidons_returned > 0)::int AS bidon_customers
      FROM filtered
    `, params),
    pool.query(`
      WITH ${cte}
      SELECT COALESCE(md.method, f.payment_method) AS method, SUM(COALESCE(md.amount, f.amount))::float AS total
      FROM filtered f
      LEFT JOIN LATERAL jsonb_to_recordset(
        CASE WHEN f.payment_method = 'MIXTO' THEN f.mixed_payment_details END
      ) AS md(method text, amount numeric) ON TRUE
      WHERE f.amount > 0
      GROUP BY 1 ORDER BY 2 DESC
    `, params),
    pool.query(`
      WITH ${cte}
      SELECT f.user_id, u.full_name AS user_name,
             COUNT(*) FILTER (WHERE f.amount > 0)::int AS collections,
             COALESCE(SUM(f.amount), 0)::float AS amount,
             COALESCE(SUM(f.balloons_returned), 0)::int AS balloons,
             COALESCE(SUM(f.bidons_returned), 0)::int AS bidons,
             COUNT(DISTINCT f.customer_id)::int AS customers,
             MAX(f.moved_at) AS last_movement_at
      FROM filtered f
      LEFT JOIN users u ON u.id = f.user_id
      GROUP BY f.user_id, u.full_name
      ORDER BY amount DESC, balloons DESC, bidons DESC
    `, params)
  ]);

  const total = rows.rows[0]?.total_rows || 0;
  return {
    filters: { date_from: from, date_to: to, user_id: userId, type: typeKey, search: term },
    operations: rows.rows.map(({ total_rows, ...row }) => ({
      ...row,
      origin_label: row.source === 'LEGACY' ? legacyOriginLabel(row) : null
    })),
    totals: { ...totals.rows[0], amount: round2(totals.rows[0].amount), by_method: byMethod.rows },
    by_user: byUser.rows,
    pagination: { page: paging.page, limit: paging.limit, total, totalPages: Math.max(1, Math.ceil(total / paging.limit)) }
  };
};

module.exports = {
  listCustomers,
  getCustomer,
  getCustomerHistory,
  listOperations
};
