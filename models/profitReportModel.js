const pool = require('../config/db');
const { toStartOfDayUTC, toEndOfDayUTC } = require('../utils/dateUtils');
const { PRODUCT_TYPES } = require('../utils/productTypes');
const {
  REWARD_ORIGINS,
  REWARD_CONCEPTS,
  WALLET_MOVEMENTS_SQL
} = require('./sqlFragments/ganagasRewards');

/* ============================================================
   REPORTE DE UTILIDAD (incluye bonos Ganagas y otros costos)

   Fórmula de gestión (todo con datos reales registrados):
     Ventas netas reconocidas  = Ventas de productos − Descuentos directos del pedido
     Utilidad bruta            = Ventas netas − Costo de los productos vendidos
     Utilidad después de bonos = Utilidad bruta − Bonos otorgados − Otros costos y gastos
     Margen de utilidad real   = Utilidad después de bonos ÷ Ventas netas × 100
                                 (no disponible si no hay ventas netas)

   - Ventas: solo pedidos ENTREGADOS (los cancelados / eliminados nunca son venta).
     Ventas = order_details.subtotal (precio real cobrado, incluye precios especiales);
     costo = order_details.unit_cost (costo de compra registrado al vender) × cantidad.
     La venta de envases (container_subtotal) se informa aparte: no tiene costo registrado.
   - Bonos: movimientos reales de la Billetera Ganagas (sqlFragments/ganagasRewards).
     Se reconocen al OTORGARSE: cuentan en el período de la fecha del movimiento. El saldo
     que el cliente canjea después (USO_SALDO) NO vuelve a restarse: la venta se reconoce
     por su precio completo y el costo del bono ya se contó cuando se generó. Los
     reintegros revierten canjes, no son bonos. Un bono del período ligado a un pedido
     entregado en el período se asigna a ese pedido; los demás (cumpleaños, ajustes,
     promociones, correcciones de pedidos de otros períodos, pedidos anulados) se muestran
     como "bonos no asociados a ventas del período".
   - Otros costos y gastos: gastos registrados en la caja del repartidor, repartidos en
     partes iguales entre los pedidos entregados de esa caja (el período en que estuvo
     abierta). La categoría define si es costo VARIABLE u OPERATIVO. Los gastos de cajas
     sin pedidos entregados se cuentan por la fecha del gasto como "no asignados".
   - Los montos del pedido (descuento, bonos, gastos, saldo canjeado) se reparten entre
     sus productos en proporción a la venta de cada línea.
   ============================================================ */

const ORDER_STATUSES = ['PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO', 'DELETED'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PROFIT_SQL = '(r.sales - r.discount - r.cost - r.bonus - r.variable_cost - r.operating_cost)';

/** Orden del detalle de ventas */
const ORDER_SORTS = {
  recent: 'rk.sold_at DESC, rk.id DESC',
  profit_desc: 'rk.profit DESC, rk.id DESC',
  profit_asc: 'rk.profit ASC, rk.id DESC',
  margin_asc: 'rk.margin_ratio ASC NULLS LAST, rk.id DESC',
  margin_desc: 'rk.margin_ratio DESC NULLS LAST, rk.id DESC',
  sales_desc: 'rk.sales DESC, rk.id DESC'
};

/* ------------------------------------------------------------
   Normalización de filtros
   ------------------------------------------------------------ */

const toPositiveInt = (value) => {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const parseIdList = (value) => {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  return [...new Set(raw.map(toPositiveInt).filter(Boolean))];
};

const normalizeFilters = (query = {}) => {
  const upper = (value) => String(value || '').trim().toUpperCase();
  const productType = upper(query.product_type);
  const balloonType = upper(query.balloon_type);
  const orderStatus = upper(query.order_status);
  const concept = upper(query.bonus_concept);
  const origin = upper(query.reward_origin);
  const sort = String(query.sort || '').trim();

  return {
    date_from: DATE_RE.test(query.date_from || '') ? query.date_from : null,
    date_to: DATE_RE.test(query.date_to || '') ? query.date_to : null,
    product_ids: parseIdList(query.product_ids ?? query.product_id),
    product_type: PRODUCT_TYPES.includes(productType) ? productType : null,
    balloon_type: /^[A-Z_]{1,20}$/.test(balloonType) ? balloonType : null,
    brand_id: toPositiveInt(query.brand_id),
    customer_id: toPositiveInt(query.customer_id),
    staff_id: toPositiveInt(query.staff_id),
    order_status: ORDER_STATUSES.includes(orderStatus) ? orderStatus : null,
    bonus_concept: REWARD_CONCEPTS[concept] ? concept : null,
    reward_origin: REWARD_ORIGINS[origin] ? origin : null,
    sort: ORDER_SORTS[sort] ? sort : 'recent',
    page: Math.max(parseInt(query.page, 10) || 1, 1),
    limit: Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 200)
  };
};

/** Filtros que limitan las líneas de pedido (producto, tipo, marca) */
const hasLineFilters = (f) =>
  f.product_ids.length > 0 || Boolean(f.product_type || f.balloon_type || f.brand_id);

/** El alcance son las ventas reconocidas (pedidos entregados) */
const isRecognizedScope = (f) => !f.order_status || f.order_status === 'ENTREGADO';

/**
 * Bonos no asociados a una venta del período (cumpleaños, ajustes, promociones,
 * pedidos luego anulados). No se pueden atribuir a un producto ni a un colaborador.
 */
const includesUnattributedBonuses = (f) => !f.order_id && !hasLineFilters(f) && !f.staff_id && isRecognizedScope(f);

/** Gastos de cajas sin pedidos entregados. No se pueden atribuir a un producto ni a un cliente. */
const includesUnallocatedExpenses = (f) => !f.order_id && !hasLineFilters(f) && !f.customer_id && isRecognizedScope(f);

/* ------------------------------------------------------------
   Construcción de SQL
   ------------------------------------------------------------ */

const createParams = () => {
  const values = [];
  return {
    values,
    add: (value) => {
      values.push(value);
      return `$${values.length}`;
    }
  };
};

/** Rango de días de Lima sobre una columna timestamptz */
const dateRangeSql = (column, f, p) => {
  let sql = '';
  if (f.date_from) sql += ` AND ${column} >= ${p.add(toStartOfDayUTC(f.date_from))}::timestamptz`;
  if (f.date_to) sql += ` AND ${column} <= ${p.add(toEndOfDayUTC(f.date_to))}::timestamptz`;
  return sql;
};

/** Filtros de bono (concepto / origen) sobre el alias de la billetera */
const bonusFilterSql = (f, p, alias = 'w') => {
  let sql = '';
  if (f.bonus_concept) sql += ` AND ${alias}.concept = ${p.add(f.bonus_concept)}`;
  if (f.reward_origin) sql += ` AND ${alias}.origin = ${p.add(f.reward_origin)}`;
  return sql;
};

/** Gastos de caja por tipo y pedidos entregados por caja (base del prorrateo) */
const REGISTER_ALLOC_CTE = `
  register_alloc AS (
    SELECT
      cr.id AS cash_register_id,
      COALESCE(ex.variable_amount, 0) AS variable_amount,
      COALESCE(ex.operating_amount, 0) AS operating_amount,
      COALESCE(ro.delivered_orders, 0) AS delivered_orders
    FROM cash_registers cr
    LEFT JOIN (
      SELECT
        e.cash_register_id,
        SUM(e.amount) FILTER (WHERE COALESCE(ec.cost_type, 'OPERATIVO') = 'VARIABLE') AS variable_amount,
        SUM(e.amount) FILTER (WHERE COALESCE(ec.cost_type, 'OPERATIVO') <> 'VARIABLE') AS operating_amount
      FROM cash_register_expenses e
      LEFT JOIN expense_categories ec ON ec.id = e.category_id
      WHERE e.status = 'active'
      GROUP BY e.cash_register_id
    ) ex ON ex.cash_register_id = cr.id
    LEFT JOIN (
      SELECT o.cash_register_id, COUNT(*) AS delivered_orders
      FROM orders o
      WHERE o.status = 1 AND o.order_status = 'ENTREGADO' AND o.cash_register_id IS NOT NULL
      GROUP BY o.cash_register_id
    ) ro ON ro.cash_register_id = cr.id
    WHERE cr.status = 'active'
  )`;

/**
 * CTEs comunes: wallet, register_alloc, order_bonus, scope_orders, scope_lines, line_facts.
 * line_facts tiene una fila por línea de pedido en alcance con todos los montos ya
 * prorrateados: units, sales, cost, discount, bonus, variable_cost, operating_cost,
 * ganagas_used y container_sales.
 */
const buildBaseCtes = (f, p) => {
  let orderWhere = 'o.status = 1';
  if (f.order_id) {
    orderWhere += ` AND o.id = ${p.add(f.order_id)}`;
  } else {
    orderWhere += f.order_status
      ? ` AND o.order_status = ${p.add(f.order_status)}`
      : ` AND o.order_status = 'ENTREGADO'`;
    orderWhere += dateRangeSql('COALESCE(o.delivery_datetime, o.order_datetime)', f, p);
    if (f.customer_id) orderWhere += ` AND o.customer_id = ${p.add(f.customer_id)}`;
    if (f.staff_id) {
      const staff = p.add(f.staff_id);
      orderWhere += ` AND (o.deliverer_id = ${staff} OR o.user_id_register = ${staff})`;
    }
  }

  const lineWhere = [];
  if (f.product_ids.length > 0) lineWhere.push(`p.id = ANY(${p.add(f.product_ids)}::int[])`);
  if (f.product_type) lineWhere.push(`p.product_type = ${p.add(f.product_type)}`);
  if (f.balloon_type) lineWhere.push(`p.balloon_type = ${p.add(f.balloon_type)}`);
  if (f.brand_id) lineWhere.push(`p.brand_id = ${p.add(f.brand_id)}`);

  return `
  WITH
  wallet AS (${WALLET_MOVEMENTS_SQL}),
  ${REGISTER_ALLOC_CTE},
  order_bonus AS (
    SELECT w.order_id, SUM(w.amount) AS bonus_amount
    FROM wallet w
    WHERE w.status = 1 AND w.kind = 'BONO' AND w.order_id IS NOT NULL
      ${f.order_id ? '' : dateRangeSql('w.registered_at', f, p)}
      ${bonusFilterSql(f, p, 'w')}
    GROUP BY w.order_id
  ),
  scope_orders AS (
    SELECT
      o.id,
      o.order_number,
      o.customer_id,
      o.deliverer_id,
      o.order_status,
      o.cash_register_id,
      (o.order_status = 'ENTREGADO') AS recognized,
      COALESCE(o.delivery_datetime, o.order_datetime) AS sold_at,
      CASE WHEN o.order_status = 'ENTREGADO' THEN COALESCE(o.discount, 0) ELSE 0 END AS discount,
      CASE WHEN o.order_status = 'ENTREGADO' THEN COALESCE(o.ganagas_balance_used, 0) ELSE 0 END AS ganagas_used,
      CASE WHEN o.order_status = 'ENTREGADO' AND ra.delivered_orders > 0
           THEN ra.variable_amount / ra.delivered_orders ELSE 0 END AS variable_cost,
      CASE WHEN o.order_status = 'ENTREGADO' AND ra.delivered_orders > 0
           THEN ra.operating_amount / ra.delivered_orders ELSE 0 END AS operating_cost,
      COALESCE(ob.bonus_amount, 0) AS bonus_amount
    FROM orders o
    LEFT JOIN register_alloc ra ON ra.cash_register_id = o.cash_register_id
    LEFT JOIN order_bonus ob ON ob.order_id = o.id
    WHERE ${orderWhere}
  ),
  scope_lines AS (
    SELECT l.*
    FROM (
      SELECT
        od.id AS line_id,
        od.order_id,
        od.product_id,
        od.quantity,
        od.unit_price,
        COALESCE(od.unit_cost, 0) AS unit_cost,
        od.subtotal AS gross_sales,
        COALESCE(od.unit_cost, 0) * od.quantity AS gross_cost,
        COALESCE(od.container_subtotal, 0) AS container_sales,
        CASE WHEN SUM(od.subtotal) OVER w > 0
             THEN od.subtotal / SUM(od.subtotal) OVER w
             ELSE 1.0 / COUNT(*) OVER w END AS share
      FROM order_details od
      JOIN scope_orders so ON so.id = od.order_id
      WHERE od.status = 1
      WINDOW w AS (PARTITION BY od.order_id)
    ) l
    JOIN products p ON p.id = l.product_id
    ${lineWhere.length > 0 ? `WHERE ${lineWhere.join(' AND ')}` : ''}
  ),
  line_facts AS (
    SELECT
      l.line_id,
      l.order_id,
      l.product_id,
      l.share,
      s.recognized,
      s.cash_register_id,
      CASE WHEN s.recognized THEN l.quantity ELSE 0 END AS units,
      CASE WHEN s.recognized THEN l.gross_sales ELSE 0 END AS sales,
      CASE WHEN s.recognized THEN l.gross_cost ELSE 0 END AS cost,
      CASE WHEN s.recognized THEN l.container_sales ELSE 0 END AS container_sales,
      s.discount * l.share AS discount,
      s.bonus_amount * l.share AS bonus,
      s.variable_cost * l.share AS variable_cost,
      s.operating_cost * l.share AS operating_cost,
      s.ganagas_used * l.share AS ganagas_used
    FROM scope_lines l
    JOIN scope_orders s ON s.id = l.order_id
  )`;
};

/**
 * Movimientos del período (por su fecha) que NO están ligados a un pedido entregado en
 * el período: sin pedido, de pedidos anulados o correcciones de pedidos de otros períodos.
 * Junto con los asignados a pedidos (order_bonus) suman todos los movimientos del período.
 */
const unattributedWalletCte = (f, p, { withBonusFilters = true } = {}) => `
  unattributed_wallet AS (
    SELECT w.*
    FROM wallet w
    LEFT JOIN orders lo ON lo.id = w.order_id
    WHERE NOT COALESCE((
        lo.status = 1 AND lo.order_status = 'ENTREGADO'
        ${dateRangeSql('COALESCE(lo.delivery_datetime, lo.order_datetime)', f, p)}
      ), FALSE)
      ${dateRangeSql('w.registered_at', f, p)}
      ${f.customer_id ? `AND COALESCE(lo.customer_id, w.customer_id) = ${p.add(f.customer_id)}` : ''}
      ${withBonusFilters ? bonusFilterSql(f, p, 'w') : ''}
  )`;

/** Gastos de cajas sin pedidos entregados, por fecha del gasto */
const unallocatedExpensesCte = (f, p) => `
  unallocated_expenses AS (
    SELECT
      e.id,
      e.cash_register_id,
      e.amount,
      e.description,
      e.expense_date,
      e.category_id,
      COALESCE(ec.name, 'Sin categoría') AS category_name,
      COALESCE(ec.cost_type, 'OPERATIVO') AS cost_type
    FROM cash_register_expenses e
    JOIN register_alloc ra ON ra.cash_register_id = e.cash_register_id
    JOIN cash_registers cr ON cr.id = e.cash_register_id
    LEFT JOIN expense_categories ec ON ec.id = e.category_id
    WHERE e.status = 'active' AND ra.delivered_orders = 0
      ${dateRangeSql('e.expense_date', f, p)}
      ${f.staff_id ? `AND cr.user_id = ${p.add(f.staff_id)}` : ''}
  )`;

/* ------------------------------------------------------------
   Cálculo de indicadores
   ------------------------------------------------------------ */

const num = (value) => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (value) => Math.round((num(value) + Number.EPSILON) * 100) / 100;

/**
 * Indicadores derivados de una fila con: sales, discount, cost, bonus,
 * variable_cost, operating_cost. Redondea a 2 decimales.
 */
const computeMetrics = (row) => {
  const sales = num(row.sales);
  const discount = num(row.discount);
  const cost = num(row.cost);
  const bonus = num(row.bonus);
  const variableCost = num(row.variable_cost);
  const operatingCost = num(row.operating_cost);
  const netSales = sales - discount;
  const grossProfit = netSales - cost;
  const otherCosts = variableCost + operatingCost;
  const profit = grossProfit - bonus - otherCosts;

  return {
    sales: round2(sales),
    discount: round2(discount),
    net_sales: round2(netSales),
    cost: round2(cost),
    gross_profit: round2(grossProfit),
    bonus: round2(bonus),
    variable_cost: round2(variableCost),
    operating_cost: round2(operatingCost),
    other_costs: round2(otherCosts),
    profit: round2(profit),
    // Margen no disponible (null) si no hay ventas netas
    margin: netSales > 0 ? round2((profit / netSales) * 100) : null,
    gross_margin: netSales > 0 ? round2((grossProfit / netSales) * 100) : null
  };
};

/* ------------------------------------------------------------
   Consultas
   ------------------------------------------------------------ */

/** Tarjetas del reporte (consolidado del período) */
const getSummary = async (filters) => {
  const f = filters;
  const p = createParams();
  const withBonus = includesUnattributedBonuses(f);
  const withExpenses = includesUnallocatedExpenses(f);

  const extraCtes = [];
  if (withBonus) extraCtes.push(unattributedWalletCte(f, p));
  if (withExpenses) extraCtes.push(unallocatedExpensesCte(f, p));

  const query = `
    ${buildBaseCtes(f, p)}${extraCtes.length > 0 ? `,${extraCtes.join(',')}` : ''}
    SELECT
      COUNT(DISTINCT lf.order_id) FILTER (WHERE lf.recognized) AS order_count,
      COUNT(DISTINCT lf.product_id) FILTER (WHERE lf.recognized) AS products_sold,
      COALESCE(SUM(lf.units), 0) AS units,
      COALESCE(SUM(lf.sales), 0) AS sales,
      COALESCE(SUM(lf.cost), 0) AS cost,
      COALESCE(SUM(lf.discount), 0) AS discount,
      COALESCE(SUM(lf.bonus), 0) AS order_bonus,
      COALESCE(SUM(lf.variable_cost), 0) AS order_variable_cost,
      COALESCE(SUM(lf.operating_cost), 0) AS order_operating_cost,
      COALESCE(SUM(lf.ganagas_used), 0) AS ganagas_used,
      COALESCE(SUM(lf.container_sales), 0) AS container_sales,
      COUNT(DISTINCT lf.order_id) FILTER (WHERE lf.recognized AND lf.discount > 0) AS orders_with_discount,
      ${withBonus
        ? `(SELECT COALESCE(SUM(amount), 0) FROM unattributed_wallet WHERE status = 1 AND kind = 'BONO')`
        : '0'} AS unattributed_bonus,
      ${withBonus
        ? `(SELECT COUNT(*) FROM unattributed_wallet WHERE status = 1 AND kind = 'BONO')`
        : '0'} AS unattributed_bonus_count,
      ${withExpenses
        ? `(SELECT COALESCE(SUM(amount) FILTER (WHERE cost_type = 'VARIABLE'), 0) FROM unallocated_expenses)`
        : '0'} AS unallocated_variable_cost,
      ${withExpenses
        ? `(SELECT COALESCE(SUM(amount) FILTER (WHERE cost_type <> 'VARIABLE'), 0) FROM unallocated_expenses)`
        : '0'} AS unallocated_operating_cost
    FROM line_facts lf
  `;

  const { rows } = await pool.query(query, p.values);
  const r = rows[0] || {};

  const unattributedBonus = num(r.unattributed_bonus);
  const unallocatedVariable = num(r.unallocated_variable_cost);
  const unallocatedOperating = num(r.unallocated_operating_cost);

  const metrics = computeMetrics({
    sales: r.sales,
    discount: r.discount,
    cost: r.cost,
    bonus: num(r.order_bonus) + unattributedBonus,
    variable_cost: num(r.order_variable_cost) + unallocatedVariable,
    operating_cost: num(r.order_operating_cost) + unallocatedOperating
  });

  return {
    ...metrics,
    order_count: parseInt(r.order_count, 10) || 0,
    products_sold: parseInt(r.products_sold, 10) || 0,
    units: round2(r.units),
    orders_with_discount: parseInt(r.orders_with_discount, 10) || 0,
    ganagas_used: round2(r.ganagas_used),
    container_sales: round2(r.container_sales),
    breakdown: {
      order_bonus: round2(r.order_bonus),
      unattributed_bonus: round2(unattributedBonus),
      unattributed_bonus_count: parseInt(r.unattributed_bonus_count, 10) || 0,
      order_variable_cost: round2(r.order_variable_cost),
      order_operating_cost: round2(r.order_operating_cost),
      unallocated_variable_cost: round2(unallocatedVariable),
      unallocated_operating_cost: round2(unallocatedOperating)
    },
    scope: {
      includes_unattributed_bonuses: includesUnattributedBonuses(f),
      includes_unallocated_expenses: includesUnallocatedExpenses(f)
    }
  };
};

/** Utilidad por producto (todos los productos con movimiento en el período) */
const getByProduct = async (filters) => {
  const f = filters;
  const p = createParams();

  const query = `
    ${buildBaseCtes(f, p)}
    SELECT
      p.id AS product_id,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      b.id AS brand_id,
      b.name AS brand_name,
      COALESCE(SUM(lf.units), 0) AS units,
      COALESCE(SUM(lf.sales), 0) AS sales,
      COALESCE(SUM(lf.cost), 0) AS cost,
      COALESCE(SUM(lf.discount), 0) AS discount,
      COALESCE(SUM(lf.bonus), 0) AS bonus,
      COALESCE(SUM(lf.variable_cost), 0) AS variable_cost,
      COALESCE(SUM(lf.operating_cost), 0) AS operating_cost,
      COUNT(DISTINCT lf.order_id) FILTER (WHERE lf.recognized) AS order_count
    FROM line_facts lf
    JOIN products p ON p.id = lf.product_id
    LEFT JOIN brands b ON b.id = p.brand_id
    GROUP BY p.id, p.code, p.name, p.product_type, p.balloon_type, b.id, b.name
  `;

  const { rows } = await pool.query(query, p.values);
  return rows
    .map(row => ({
      product_id: row.product_id,
      product_code: row.product_code,
      product_name: row.product_name,
      product_type: row.product_type,
      balloon_type: row.balloon_type,
      brand_id: row.brand_id,
      brand_name: row.brand_name,
      units: round2(row.units),
      order_count: parseInt(row.order_count, 10) || 0,
      ...computeMetrics(row)
    }))
    .sort((a, b) => b.profit - a.profit || b.sales - a.sales);
};

/** Detalle de ventas: un registro por pedido con su utilidad (paginado y ordenable) */
const getOrders = async (filters, { all = false } = {}) => {
  const f = filters;
  const p = createParams();
  const base = buildBaseCtes(f, p);
  const pagination = all
    ? ''
    : `LIMIT ${p.add(f.limit)} OFFSET ${p.add((f.page - 1) * f.limit)}`;

  const query = `
    ${base},
    order_rows AS (
      SELECT
        s.id, s.order_number, s.order_status, s.sold_at, s.customer_id, s.deliverer_id,
        s.cash_register_id, s.recognized,
        SUM(lf.units) AS units,
        SUM(lf.sales) AS sales,
        SUM(lf.cost) AS cost,
        SUM(lf.discount) AS discount,
        SUM(lf.bonus) AS bonus,
        SUM(lf.variable_cost) AS variable_cost,
        SUM(lf.operating_cost) AS operating_cost,
        SUM(lf.ganagas_used) AS ganagas_used,
        SUM(lf.container_sales) AS container_sales
      FROM line_facts lf
      JOIN scope_orders s ON s.id = lf.order_id
      GROUP BY s.id, s.order_number, s.order_status, s.sold_at, s.customer_id, s.deliverer_id,
               s.cash_register_id, s.recognized
    ),
    ranked AS (
      SELECT
        r.*,
        ${PROFIT_SQL} AS profit,
        CASE WHEN r.sales - r.discount > 0
             THEN ${PROFIT_SQL} / (r.sales - r.discount) END AS margin_ratio
      FROM order_rows r
    )
    SELECT
      rk.*,
      COUNT(*) OVER () AS total_count,
      cu.full_name AS customer_name,
      c.address AS customer_address,
      c.district AS customer_district,
      du.full_name AS deliverer_name,
      cr.register_number,
      (
        SELECT string_agg(
          pp.name || ' ×' || trim(trailing '.' FROM trim(trailing '0' FROM sl.quantity::text)),
          ', ' ORDER BY sl.line_id
        )
        FROM scope_lines sl
        JOIN products pp ON pp.id = sl.product_id
        WHERE sl.order_id = rk.id
      ) AS products_summary
    FROM ranked rk
    JOIN customers c ON c.id = rk.customer_id
    LEFT JOIN users cu ON cu.id = c.user_id
    LEFT JOIN users du ON du.id = rk.deliverer_id
    LEFT JOIN cash_registers cr ON cr.id = rk.cash_register_id
    ORDER BY ${ORDER_SORTS[f.sort] || ORDER_SORTS.recent}
    ${pagination}
  `;

  const { rows } = await pool.query(query, p.values);
  const total = rows.length > 0 ? parseInt(rows[0].total_count, 10) : 0;

  const data = rows.map(row => ({
    order_id: row.id,
    order_number: row.order_number,
    order_status: row.order_status,
    recognized: row.recognized,
    sold_at: row.sold_at,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_address: row.customer_address,
    customer_district: row.customer_district,
    deliverer_name: row.deliverer_name,
    register_number: row.register_number,
    products_summary: row.products_summary,
    units: round2(row.units),
    ganagas_used: round2(row.ganagas_used),
    container_sales: round2(row.container_sales),
    ...computeMetrics(row)
  }));

  return {
    data,
    pagination: {
      page: all ? 1 : f.page,
      limit: all ? total : f.limit,
      total,
      totalPages: all ? 1 : Math.max(Math.ceil(total / f.limit), 1)
    }
  };
};

/** Detalle completo de un pedido: líneas, bonos generados y gastos de su caja */
const getOrderDetail = async (orderId) => {
  const f = normalizeFilters({});
  f.order_id = orderId;

  const p = createParams();
  const base = buildBaseCtes(f, p);

  const headerQuery = `
    ${base}
    SELECT
      o.id, o.order_number, o.order_status, o.status,
      COALESCE(o.delivery_datetime, o.order_datetime) AS sold_at,
      o.order_datetime, o.delivery_datetime,
      o.subtotal AS order_subtotal, o.discount AS order_discount,
      o.ganagas_balance_used, o.total AS order_total,
      o.actual_payment_method, o.payment_method, o.is_credit,
      c.id AS customer_id, cu.full_name AS customer_name,
      c.address AS customer_address, c.district AS customer_district,
      du.full_name AS deliverer_name,
      cr.id AS cash_register_id, cr.register_number, cr.open_date, cr.open_time, cr.close_time,
      cr.register_status, cru.full_name AS register_user_name,
      ra.variable_amount AS register_variable_amount,
      ra.operating_amount AS register_operating_amount,
      ra.delivered_orders AS register_delivered_orders,
      (SELECT COALESCE(SUM(lf.sales), 0) FROM line_facts lf) AS sales,
      (SELECT COALESCE(SUM(lf.cost), 0) FROM line_facts lf) AS cost,
      (SELECT COALESCE(SUM(lf.discount), 0) FROM line_facts lf) AS discount,
      (SELECT COALESCE(SUM(lf.bonus), 0) FROM line_facts lf) AS bonus,
      (SELECT COALESCE(SUM(lf.variable_cost), 0) FROM line_facts lf) AS variable_cost,
      (SELECT COALESCE(SUM(lf.operating_cost), 0) FROM line_facts lf) AS operating_cost,
      (SELECT COALESCE(SUM(lf.container_sales), 0) FROM line_facts lf) AS container_sales
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users cu ON cu.id = c.user_id
    LEFT JOIN users du ON du.id = o.deliverer_id
    LEFT JOIN cash_registers cr ON cr.id = o.cash_register_id
    LEFT JOIN users cru ON cru.id = cr.user_id
    LEFT JOIN register_alloc ra ON ra.cash_register_id = o.cash_register_id
    WHERE o.id = ${p.add(orderId)}
  `;

  const { rows } = await pool.query(headerQuery, p.values);
  const header = rows[0];
  if (!header) return null;

  const linesParams = createParams();
  const linesQuery = `
    ${buildBaseCtes(f, linesParams)}
    SELECT
      lf.line_id, lf.product_id, lf.units, lf.sales, lf.cost, lf.discount, lf.bonus,
      lf.variable_cost, lf.operating_cost, lf.container_sales,
      sl.quantity, sl.unit_price, sl.unit_cost,
      p.code AS product_code, p.name AS product_name, p.product_type, b.name AS brand_name
    FROM line_facts lf
    JOIN scope_lines sl ON sl.line_id = lf.line_id
    JOIN products p ON p.id = lf.product_id
    LEFT JOIN brands b ON b.id = p.brand_id
    ORDER BY lf.line_id
  `;

  const movementsQuery = `
    WITH wallet AS (${WALLET_MOVEMENTS_SQL})
    SELECT
      w.id, w.concept, w.origin, w.kind, w.amount, w.status, w.registered_at, w.description,
      w.customer_id, bu.full_name AS beneficiary_name,
      w.related_customer_id, ru.full_name AS related_customer_name
    FROM wallet w
    LEFT JOIN customers bc ON bc.id = w.customer_id
    LEFT JOIN users bu ON bu.id = bc.user_id
    LEFT JOIN customers rc ON rc.id = w.related_customer_id
    LEFT JOIN users ru ON ru.id = rc.user_id
    WHERE w.order_id = $1
    ORDER BY w.registered_at, w.id
  `;

  const expensesQuery = `
    SELECT
      e.id, e.amount, e.description, e.expense_date, e.payment_method,
      COALESCE(ec.name, 'Sin categoría') AS category_name,
      COALESCE(ec.cost_type, 'OPERATIVO') AS cost_type
    FROM cash_register_expenses e
    LEFT JOIN expense_categories ec ON ec.id = e.category_id
    WHERE e.cash_register_id = $1 AND e.status = 'active'
    ORDER BY e.expense_date, e.id
  `;

  const [linesResult, movementsResult, expensesResult] = await Promise.all([
    pool.query(linesQuery, linesParams.values),
    pool.query(movementsQuery, [orderId]),
    header.cash_register_id
      ? pool.query(expensesQuery, [header.cash_register_id])
      : Promise.resolve({ rows: [] })
  ]);

  const recognized = header.order_status === 'ENTREGADO' && Number(header.status) === 1;
  const deliveredInRegister = parseInt(header.register_delivered_orders, 10) || 0;

  return {
    order: {
      order_id: header.id,
      order_number: header.order_number,
      order_status: header.order_status,
      recognized,
      sold_at: header.sold_at,
      order_datetime: header.order_datetime,
      delivery_datetime: header.delivery_datetime,
      payment_method: header.actual_payment_method || header.payment_method,
      is_credit: header.is_credit,
      order_total: round2(header.order_total),
      ganagas_used: round2(header.ganagas_balance_used),
      container_sales: round2(header.container_sales),
      customer_id: header.customer_id,
      customer_name: header.customer_name,
      customer_address: header.customer_address,
      customer_district: header.customer_district,
      deliverer_name: header.deliverer_name,
      ...computeMetrics(header)
    },
    lines: linesResult.rows.map(line => ({
      line_id: line.line_id,
      product_id: line.product_id,
      product_code: line.product_code,
      product_name: line.product_name,
      product_type: line.product_type,
      brand_name: line.brand_name,
      quantity: round2(line.quantity),
      unit_price: round2(line.unit_price),
      unit_cost: round2(line.unit_cost),
      container_sales: round2(line.container_sales),
      ...computeMetrics(line)
    })),
    bonuses: movementsResult.rows.map(m => ({
      id: m.id,
      concept: m.concept,
      concept_label: REWARD_CONCEPTS[m.concept]?.label || m.concept,
      origin: m.origin,
      origin_label: REWARD_ORIGINS[m.origin] || null,
      kind: m.kind,
      amount: round2(m.amount),
      active: Number(m.status) === 1,
      registered_at: m.registered_at,
      description: m.description,
      beneficiary_id: m.customer_id,
      beneficiary_name: m.beneficiary_name,
      related_customer_id: m.related_customer_id,
      related_customer_name: m.related_customer_name
    })),
    cash_register: header.cash_register_id ? {
      id: header.cash_register_id,
      register_number: header.register_number,
      user_name: header.register_user_name,
      open_date: header.open_date,
      open_time: header.open_time,
      close_time: header.close_time,
      register_status: header.register_status,
      delivered_orders: deliveredInRegister,
      variable_amount: round2(header.register_variable_amount),
      operating_amount: round2(header.register_operating_amount),
      variable_per_order: deliveredInRegister > 0 ? round2(num(header.register_variable_amount) / deliveredInRegister) : 0,
      operating_per_order: deliveredInRegister > 0 ? round2(num(header.register_operating_amount) / deliveredInRegister) : 0,
      expenses: expensesResult.rows.map(e => ({
        id: e.id,
        category_name: e.category_name,
        cost_type: e.cost_type,
        amount: round2(e.amount),
        description: e.description,
        expense_date: e.expense_date,
        payment_method: e.payment_method
      }))
    } : null
  };
};

/**
 * Bonos dentro del alcance del reporte (mismo criterio que la tarjeta "Bonos Ganagas otorgados"):
 * los movimientos de los pedidos en alcance (ponderados por la parte del pedido que entra
 * en los filtros de producto) + los no asociados a ventas cuando corresponde.
 * Incluye todas las naturalezas (BONO, USO, REINTEGRO) y los anulados para el historial.
 */
const buildBonusScopeCtes = (f, p) => {
  const withUnattributed = includesUnattributedBonuses(f);
  const ctes = [
    buildBaseCtes(f, p),
    `scope_order_share AS (
      SELECT order_id, SUM(share) AS weight FROM line_facts GROUP BY order_id
    )`
  ];
  if (withUnattributed) ctes.push(unattributedWalletCte(f, p, { withBonusFilters: false }));

  const bonusFilter = bonusFilterSql(f, p, 'w');
  ctes.push(`bonus_scope AS (
      SELECT w.*, sos.weight, TRUE AS attributed
      FROM wallet w
      JOIN scope_order_share sos ON sos.order_id = w.order_id
      WHERE TRUE ${dateRangeSql('w.registered_at', f, p)} ${bonusFilter}
      ${withUnattributed ? `
      UNION ALL
      SELECT w.*, 1::numeric AS weight, FALSE AS attributed
      FROM unattributed_wallet w
      WHERE TRUE ${bonusFilter}` : ''}
    )`);

  return ctes.join(',\n');
};

/**
 * Bonos Ganagas:
 *  - wallet:       movimiento de la billetera en el período (saldo inicial, generados,
 *                  reversiones, canjes, reintegros y saldo pendiente al cierre).
 *  - composition:  bonos por concepto y origen dentro del alcance del reporte.
 *  - movements:    movimientos con cliente, importe, fecha, motivo, pedido / referido y estado.
 */
const getBonuses = async (filters, { all = false } = {}) => {
  const f = filters;

  // 1) Movimiento de la billetera: saldo real de los clientes (solo aplica el filtro de cliente)
  const wp = createParams();
  const fromParam = f.date_from ? wp.add(toStartOfDayUTC(f.date_from)) : null;
  const toParam = f.date_to ? wp.add(toEndOfDayUTC(f.date_to)) : null;
  const inRange = [
    fromParam ? `registered_at >= ${fromParam}::timestamptz` : 'TRUE',
    toParam ? `registered_at <= ${toParam}::timestamptz` : 'TRUE'
  ].join(' AND ');
  const untilEnd = toParam ? `registered_at <= ${toParam}::timestamptz` : 'TRUE';

  const walletQuery = `
    WITH wallet AS (${WALLET_MOVEMENTS_SQL})
    SELECT
      ${fromParam ? `COALESCE(SUM(amount) FILTER (WHERE registered_at < ${fromParam}::timestamptz), 0)` : '0'} AS opening,
      COALESCE(SUM(amount) FILTER (WHERE ${inRange} AND kind = 'BONO' AND amount > 0), 0) AS generated,
      COUNT(*) FILTER (WHERE ${inRange} AND kind = 'BONO' AND amount > 0) AS generated_count,
      COALESCE(SUM(amount) FILTER (WHERE ${inRange} AND kind = 'BONO' AND amount < 0), 0) AS reversed,
      COUNT(*) FILTER (WHERE ${inRange} AND kind = 'BONO' AND amount < 0) AS reversed_count,
      COALESCE(SUM(amount) FILTER (WHERE ${inRange} AND kind = 'USO'), 0) AS used,
      COUNT(*) FILTER (WHERE ${inRange} AND kind = 'USO') AS used_count,
      COALESCE(SUM(amount) FILTER (WHERE ${inRange} AND kind = 'REINTEGRO'), 0) AS reinstated,
      COUNT(*) FILTER (WHERE ${inRange} AND kind = 'REINTEGRO') AS reinstated_count,
      COALESCE(SUM(amount) FILTER (WHERE ${untilEnd}), 0) AS closing
    FROM wallet
    WHERE status = 1
      ${f.customer_id ? `AND customer_id = ${wp.add(f.customer_id)}` : ''}
  `;

  // 2) Composición por concepto y origen
  const cp = createParams();
  const compositionQuery = `
    ${buildBonusScopeCtes(f, cp)}
    SELECT
      concept,
      origin,
      kind,
      COUNT(*) AS movements,
      COUNT(DISTINCT customer_id) AS beneficiaries,
      COALESCE(SUM(amount * weight) FILTER (WHERE amount > 0), 0) AS positive_amount,
      COALESCE(SUM(amount * weight) FILTER (WHERE amount < 0), 0) AS negative_amount,
      COALESCE(SUM(amount * weight) FILTER (WHERE attributed), 0) AS order_amount,
      COALESCE(SUM(amount * weight) FILTER (WHERE NOT attributed), 0) AS unattributed_amount
    FROM bonus_scope
    WHERE status = 1
    GROUP BY concept, origin, kind
    ORDER BY kind, SUM(amount * weight) DESC
  `;

  // 3) Movimientos (paginados)
  const mp = createParams();
  const scopeCtes = buildBonusScopeCtes(f, mp);
  const pagination = all ? '' : `LIMIT ${mp.add(f.limit)} OFFSET ${mp.add((f.page - 1) * f.limit)}`;
  const movementsQuery = `
    ${scopeCtes}
    SELECT
      bs.id, bs.concept, bs.origin, bs.kind, bs.amount, bs.weight, bs.attributed, bs.status,
      bs.registered_at, bs.description, bs.order_id, bs.customer_id, bs.related_customer_id,
      COUNT(*) OVER () AS total_count,
      bu.full_name AS beneficiary_name,
      bc.address AS beneficiary_address,
      bc.district AS beneficiary_district,
      o.order_number, o.order_status,
      ru.full_name AS related_customer_name
    FROM bonus_scope bs
    LEFT JOIN customers bc ON bc.id = bs.customer_id
    LEFT JOIN users bu ON bu.id = bc.user_id
    LEFT JOIN orders o ON o.id = bs.order_id
    LEFT JOIN customers rc ON rc.id = bs.related_customer_id
    LEFT JOIN users ru ON ru.id = rc.user_id
    ORDER BY bs.registered_at DESC, bs.id DESC
    ${pagination}
  `;

  const [walletResult, compositionResult, movementsResult] = await Promise.all([
    pool.query(walletQuery, wp.values),
    pool.query(compositionQuery, cp.values),
    pool.query(movementsQuery, mp.values)
  ]);

  const w = walletResult.rows[0] || {};
  const total = movementsResult.rows.length > 0 ? parseInt(movementsResult.rows[0].total_count, 10) : 0;

  const composition = compositionResult.rows.map(row => ({
    concept: row.concept,
    concept_label: REWARD_CONCEPTS[row.concept]?.label || row.concept,
    origin: row.origin,
    origin_label: REWARD_ORIGINS[row.origin] || null,
    kind: row.kind,
    movements: parseInt(row.movements, 10) || 0,
    beneficiaries: parseInt(row.beneficiaries, 10) || 0,
    granted: round2(row.positive_amount),
    reversed: round2(row.negative_amount),
    net: round2(num(row.positive_amount) + num(row.negative_amount)),
    order_amount: round2(row.order_amount),
    unattributed_amount: round2(row.unattributed_amount)
  }));

  const bonusItems = composition.filter(c => c.kind === 'BONO');
  const sumOf = (items, key) => round2(items.reduce((sum, item) => sum + item[key], 0));

  // Totales por origen (solo bonos: lo que cuesta el programa)
  const byOrigin = Object.keys(REWARD_ORIGINS).map(origin => {
    const items = bonusItems.filter(c => c.origin === origin);
    return {
      origin,
      label: REWARD_ORIGINS[origin],
      movements: items.reduce((sum, c) => sum + c.movements, 0),
      granted: sumOf(items, 'granted'),
      reversed: sumOf(items, 'reversed'),
      net: sumOf(items, 'net')
    };
  });

  return {
    wallet: {
      opening: round2(w.opening),
      generated: round2(w.generated),
      generated_count: parseInt(w.generated_count, 10) || 0,
      reversed: round2(w.reversed),
      reversed_count: parseInt(w.reversed_count, 10) || 0,
      used: round2(w.used),
      used_count: parseInt(w.used_count, 10) || 0,
      reinstated: round2(w.reinstated),
      reinstated_count: parseInt(w.reinstated_count, 10) || 0,
      closing: round2(w.closing)
    },
    scope_totals: {
      granted: sumOf(bonusItems, 'granted'),
      reversed: sumOf(bonusItems, 'reversed'),
      net: sumOf(bonusItems, 'net'),
      used_in_sales: sumOf(composition.filter(c => c.kind === 'USO'), 'net'),
      reinstated: sumOf(composition.filter(c => c.kind === 'REINTEGRO'), 'net')
    },
    by_origin: byOrigin,
    composition,
    movements: movementsResult.rows.map(m => ({
      id: m.id,
      concept: m.concept,
      concept_label: REWARD_CONCEPTS[m.concept]?.label || m.concept,
      origin: m.origin,
      origin_label: REWARD_ORIGINS[m.origin] || null,
      kind: m.kind,
      amount: round2(m.amount),
      attributed_amount: round2(num(m.amount) * num(m.weight)),
      share_percent: round2(num(m.weight) * 100),
      attributed: m.attributed,
      active: Number(m.status) === 1,
      registered_at: m.registered_at,
      description: m.description,
      order_id: m.order_id,
      order_number: m.order_number,
      order_status: m.order_status,
      customer_id: m.customer_id,
      beneficiary_name: m.beneficiary_name,
      beneficiary_address: m.beneficiary_address,
      beneficiary_district: m.beneficiary_district,
      related_customer_id: m.related_customer_id,
      related_customer_name: m.related_customer_name
    })),
    pagination: {
      page: all ? 1 : f.page,
      limit: all ? total : f.limit,
      total,
      totalPages: all ? 1 : Math.max(Math.ceil(total / f.limit), 1)
    }
  };
};

/**
 * Cajas en alcance con su prorrateo: la fracción de los gastos de cada caja que cae
 * en el reporte = pedidos (o parte de pedidos, con filtro de producto) en alcance ÷
 * pedidos entregados de la caja. Las cajas sin pedidos entregados entran completas
 * (fracción 1) como gastos no asignados, cuando corresponde.
 */
const buildRegisterScopeCtes = (f, p) => {
  const withUnallocated = includesUnallocatedExpenses(f);
  const ctes = [buildBaseCtes(f, p)];
  if (withUnallocated) ctes.push(unallocatedExpensesCte(f, p));

  ctes.push(`register_scope AS (
      SELECT
        lf.cash_register_id,
        SUM(lf.share) FILTER (WHERE lf.recognized) AS scoped_equivalent,
        COUNT(DISTINCT lf.order_id) FILTER (WHERE lf.recognized) AS scoped_orders
      FROM line_facts lf
      WHERE lf.cash_register_id IS NOT NULL
      GROUP BY lf.cash_register_id
    )`);

  ctes.push(`register_rows AS (
      SELECT
        ra.cash_register_id,
        ra.variable_amount,
        ra.operating_amount,
        ra.delivered_orders,
        rs.scoped_orders,
        CASE WHEN ra.delivered_orders > 0
             THEN COALESCE(rs.scoped_equivalent, 0) / ra.delivered_orders ELSE 0 END AS fraction,
        TRUE AS allocated
      FROM register_scope rs
      JOIN register_alloc ra ON ra.cash_register_id = rs.cash_register_id
      WHERE ra.variable_amount + ra.operating_amount > 0
      ${withUnallocated ? `
      UNION ALL
      SELECT
        ue.cash_register_id,
        COALESCE(SUM(ue.amount) FILTER (WHERE ue.cost_type = 'VARIABLE'), 0),
        COALESCE(SUM(ue.amount) FILTER (WHERE ue.cost_type <> 'VARIABLE'), 0),
        0,
        0,
        1::numeric,
        FALSE
      FROM unallocated_expenses ue
      GROUP BY ue.cash_register_id` : ''}
    )`);

  return { sql: ctes.join(',\n'), withUnallocated };
};

/**
 * Otros costos y gastos: cajas con gastos en el alcance (con su prorrateo),
 * totales por categoría y los registros de gasto.
 */
const getExpenses = async (filters) => {
  const f = filters;

  const rp = createParams();
  const registerScope = buildRegisterScopeCtes(f, rp);
  const registersQuery = `
    ${registerScope.sql}
    SELECT
      rr.cash_register_id, rr.allocated, rr.variable_amount, rr.operating_amount,
      rr.delivered_orders, rr.scoped_orders, rr.fraction,
      cr.register_number, cr.open_date, cr.open_time, cr.close_time, cr.register_status,
      u.full_name AS user_name
    FROM register_rows rr
    JOIN cash_registers cr ON cr.id = rr.cash_register_id
    LEFT JOIN users u ON u.id = cr.user_id
    ORDER BY cr.open_time DESC, cr.id DESC
  `;

  const ep = createParams();
  const expenseScope = buildRegisterScopeCtes(f, ep);
  const expensesQuery = `
    ${expenseScope.sql}
    SELECT
      e.id, e.cash_register_id, e.amount, e.description, e.expense_date, e.payment_method,
      e.category_id,
      COALESCE(ec.name, 'Sin categoría') AS category_name,
      COALESCE(ec.cost_type, 'OPERATIVO') AS cost_type,
      rr.fraction, rr.allocated, rr.delivered_orders,
      cr.register_number, u.full_name AS user_name
    FROM register_rows rr
    JOIN cash_register_expenses e ON e.cash_register_id = rr.cash_register_id AND e.status = 'active'
    JOIN cash_registers cr ON cr.id = rr.cash_register_id
    LEFT JOIN users u ON u.id = cr.user_id
    LEFT JOIN expense_categories ec ON ec.id = e.category_id
    ${expenseScope.withUnallocated
      ? 'WHERE rr.allocated OR e.id IN (SELECT id FROM unallocated_expenses)'
      : ''}
    ORDER BY e.expense_date DESC, e.id DESC
  `;

  const [registersResult, expensesResult] = await Promise.all([
    pool.query(registersQuery, rp.values),
    pool.query(expensesQuery, ep.values)
  ]);

  const registers = registersResult.rows.map(row => {
    const variableAmount = num(row.variable_amount);
    const operatingAmount = num(row.operating_amount);
    const fraction = num(row.fraction);
    const delivered = parseInt(row.delivered_orders, 10) || 0;
    return {
      cash_register_id: row.cash_register_id,
      register_number: row.register_number,
      user_name: row.user_name,
      open_date: row.open_date,
      open_time: row.open_time,
      close_time: row.close_time,
      register_status: row.register_status,
      allocated: row.allocated,
      delivered_orders: delivered,
      scoped_orders: parseInt(row.scoped_orders, 10) || 0,
      variable_amount: round2(variableAmount),
      operating_amount: round2(operatingAmount),
      total_amount: round2(variableAmount + operatingAmount),
      per_order: delivered > 0 ? round2((variableAmount + operatingAmount) / delivered) : null,
      allocated_variable: round2(variableAmount * fraction),
      allocated_operating: round2(operatingAmount * fraction),
      allocated_total: round2((variableAmount + operatingAmount) * fraction)
    };
  });

  const expenses = expensesResult.rows.map(row => {
    const amount = num(row.amount);
    const delivered = parseInt(row.delivered_orders, 10) || 0;
    return {
      id: row.id,
      cash_register_id: row.cash_register_id,
      register_number: row.register_number,
      user_name: row.user_name,
      category_id: row.category_id,
      category_name: row.category_name,
      cost_type: row.cost_type,
      amount: round2(amount),
      description: row.description,
      expense_date: row.expense_date,
      payment_method: row.payment_method,
      allocated: row.allocated,
      delivered_orders: delivered,
      per_order: delivered > 0 ? round2(amount / delivered) : null,
      allocated_amount: round2(amount * num(row.fraction))
    };
  });

  // Totales por categoría (lo asignado al alcance del reporte)
  const categoryMap = new Map();
  expensesResult.rows.forEach(row => {
    const key = String(row.category_id || 0);
    const current = categoryMap.get(key) || {
      category_id: row.category_id,
      category_name: row.category_name,
      cost_type: row.cost_type,
      records: 0,
      registered_amount: 0,
      allocated_amount: 0
    };
    current.records += 1;
    current.registered_amount += num(row.amount);
    current.allocated_amount += num(row.amount) * num(row.fraction);
    categoryMap.set(key, current);
  });
  const categories = [...categoryMap.values()]
    .map(c => ({ ...c, registered_amount: round2(c.registered_amount), allocated_amount: round2(c.allocated_amount) }))
    .sort((a, b) => b.allocated_amount - a.allocated_amount);

  const sumBy = (list, key, predicate = () => true) =>
    round2(list.filter(predicate).reduce((sum, item) => sum + num(item[key]), 0));

  return {
    totals: {
      variable_cost: sumBy(registers, 'allocated_variable'),
      operating_cost: sumBy(registers, 'allocated_operating'),
      total: sumBy(registers, 'allocated_total'),
      unallocated_total: sumBy(registers, 'allocated_total', r => !r.allocated),
      registers: registers.length,
      records: expenses.length
    },
    categories,
    registers,
    expenses
  };
};


/** Catálogos de los filtros: colaboradores, marcas, tipos de balón, conceptos y orígenes */
const getFilterOptions = async () => {
  const [staffResult, brandsResult, balloonResult] = await Promise.all([
    pool.query(`
      SELECT u.id, u.full_name, r.code AS role_code, u.status
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE r.code IN ('BASE', 'REPARTIDOR')
        AND u.status <> 'deleted'
      ORDER BY r.code, u.full_name
    `),
    pool.query(`
      SELECT id, name, product_type
      FROM brands
      WHERE status <> 'deleted'
      ORDER BY name
    `),
    pool.query(`
      SELECT DISTINCT balloon_type
      FROM products
      WHERE balloon_type IS NOT NULL AND balloon_type <> ''
      ORDER BY balloon_type
    `)
  ]);

  return {
    staff: staffResult.rows,
    brands: brandsResult.rows,
    balloon_types: balloonResult.rows.map(r => r.balloon_type),
    bonus_concepts: Object.entries(REWARD_CONCEPTS).map(([value, c]) => ({
      value,
      label: c.label,
      kind: c.kind,
      origin: c.origin
    })),
    reward_origins: Object.entries(REWARD_ORIGINS).map(([value, label]) => ({ value, label }))
  };
};

/* ------------------------------------------------------------
   UTILIDAD GENERAL POR ACTIVIDAD
   - Productos (GLP, agua, accesorios, limpieza): misma fórmula del reporte, agrupada por
     tipo de producto (ventas netas − costo − bonos − gastos de caja prorrateados).
   - Servicios a domicilio FINALIZADOS en el período (por fecha de finalización):
       Ingresos = precio del servicio
       Costos   = productos e insumos + mano de obra + otros costos directos
   - Los productos usados en un servicio salen del almacén con un movimiento de inventario
     (nunca con un pedido), así que no son venta ni costo de productos: su costo se cuenta
     UNA sola vez, como costo del servicio.
   - Bonos y gastos que no se pueden asignar a una venta van en una fila aparte, para que
     el total coincida con el resumen del reporte más los servicios.
   ------------------------------------------------------------ */

const PRODUCT_ACTIVITY_LABELS = {
  BALON_GAS: 'Venta de GLP (balones de gas)',
  BIDON_AGUA: 'Venta de agua',
  ACCESORIO: 'Venta de accesorios',
  LIMPIEZA_HOGAR: 'Venta de productos de limpieza'
};
const SERVICE_ACTIVITY_LABELS = {
  MANTENIMIENTO_REPARACION: 'Servicio de mantenimiento y reparación',
  LAVADO_COCINA: 'Servicio de lavado de cocina'
};

/** Los servicios no tienen producto, marca ni estado de pedido: con esos filtros no se incluyen */
const includesServices = (f) => !f.order_id && !hasLineFilters(f) && isRecognizedScope(f);

const activityRow = ({ key, label, group, count, units = null, income, productCost, laborCost = 0, otherCosts, detail }) => {
  const totalCost = num(productCost) + num(laborCost) + num(otherCosts);
  const profit = num(income) - totalCost;
  return {
    key,
    label,
    group,
    count: parseInt(count, 10) || 0,
    units: units === null ? null : round2(units),
    income: round2(income),
    product_cost: round2(productCost),
    labor_cost: round2(laborCost),
    other_costs: round2(otherCosts),
    total_cost: round2(totalCost),
    profit: round2(profit),
    margin: num(income) > 0 ? round2((profit / num(income)) * 100) : null,
    detail
  };
};

const getActivities = async (filters) => {
  const f = filters;
  const p = createParams();
  const productQuery = `
    ${buildBaseCtes(f, p)}
    SELECT
      p.product_type,
      COUNT(DISTINCT lf.order_id) FILTER (WHERE lf.recognized) AS order_count,
      COALESCE(SUM(lf.units), 0) AS units,
      COALESCE(SUM(lf.sales), 0) AS sales,
      COALESCE(SUM(lf.cost), 0) AS cost,
      COALESCE(SUM(lf.discount), 0) AS discount,
      COALESCE(SUM(lf.bonus), 0) AS bonus,
      COALESCE(SUM(lf.variable_cost), 0) AS variable_cost,
      COALESCE(SUM(lf.operating_cost), 0) AS operating_cost
    FROM line_facts lf
    JOIN products p ON p.id = lf.product_id
    GROUP BY p.product_type
  `;

  const withServices = includesServices(f);
  const sp = createParams();
  let serviceWhere = `r.status = 'FINALIZADO'${dateRangeSql('r.finished_at', f, sp)}`;
  if (f.customer_id) serviceWhere += ` AND r.customer_id = ${sp.add(f.customer_id)}`;
  if (f.staff_id) serviceWhere += ` AND r.worker_id = ${sp.add(f.staff_id)}`;
  const serviceQuery = `
    SELECT
      r.service_kind,
      COUNT(*)::int AS count,
      COALESCE(SUM(COALESCE(r.agreed_price, r.estimated_price, 0)), 0) AS income,
      COALESCE(SUM(r.materials_cost), 0) AS items_cost,
      COALESCE(SUM(r.labor_cost), 0) AS labor_cost,
      COALESCE(SUM(r.other_costs), 0) AS other_costs,
      COALESCE(SUM(r.amount_paid), 0) AS collected
    FROM home_service_requests r
    WHERE ${serviceWhere}
    GROUP BY r.service_kind
  `;

  const [productResult, summary, serviceResult] = await Promise.all([
    pool.query(productQuery, p.values),
    getSummary(f),
    withServices ? pool.query(serviceQuery, sp.values) : Promise.resolve({ rows: [] })
  ]);

  const productTypes = f.product_type ? [f.product_type] : PRODUCT_TYPES;
  const byType = new Map(productResult.rows.map((r) => [r.product_type, r]));
  const rows = productTypes.map((type) => {
    const r = byType.get(type) || {};
    const m = computeMetrics(r);
    return activityRow({
      key: type,
      label: PRODUCT_ACTIVITY_LABELS[type] || type,
      group: 'PRODUCTOS',
      count: r.order_count,
      units: r.units || 0,
      income: m.net_sales,
      productCost: m.cost,
      otherCosts: m.bonus + m.other_costs,
      detail: {
        sales: m.sales,
        discount: m.discount,
        bonus: m.bonus,
        variable_cost: m.variable_cost,
        operating_cost: m.operating_cost
      }
    });
  });

  if (withServices) {
    const byKind = new Map(serviceResult.rows.map((r) => [r.service_kind, r]));
    for (const kind of Object.keys(SERVICE_ACTIVITY_LABELS)) {
      const r = byKind.get(kind) || {};
      rows.push(activityRow({
        key: kind,
        label: SERVICE_ACTIVITY_LABELS[kind],
        group: 'SERVICIOS',
        count: r.count,
        income: r.income,
        productCost: r.items_cost,
        laborCost: r.labor_cost,
        otherCosts: r.other_costs,
        detail: {
          collected: round2(r.collected),
          pending: round2(Math.max(0, num(r.income) - num(r.collected)))
        }
      }));
    }
  }

  // Bonos sin venta asociada y gastos de cajas sin pedidos entregados
  const b = summary.breakdown;
  const unassignedBonus = num(b.unattributed_bonus);
  const unassignedExpenses = num(b.unallocated_variable_cost) + num(b.unallocated_operating_cost);
  if (unassignedBonus > 0.004 || unassignedExpenses > 0.004) {
    rows.push(activityRow({
      key: 'NO_ASIGNADOS',
      label: 'Bonos y gastos no asignados a una venta',
      group: 'AJUSTES',
      count: 0,
      income: 0,
      productCost: 0,
      otherCosts: unassignedBonus + unassignedExpenses,
      detail: { bonus: round2(unassignedBonus), expenses: round2(unassignedExpenses) }
    }));
  }

  const sum = (key) => rows.reduce((acc, r) => acc + num(r[key]), 0);
  const totalIncome = sum('income');
  const total = {
    income: round2(totalIncome),
    product_cost: round2(sum('product_cost')),
    labor_cost: round2(sum('labor_cost')),
    other_costs: round2(sum('other_costs')),
    total_cost: round2(sum('total_cost')),
    profit: round2(sum('profit')),
    margin: totalIncome > 0 ? round2((sum('profit') / totalIncome) * 100) : null,
    order_count: summary.order_count,
    service_count: rows.filter((r) => r.group === 'SERVICIOS').reduce((acc, r) => acc + r.count, 0)
  };
  for (const row of rows) {
    row.income_share = totalIncome > 0 ? round2((row.income / totalIncome) * 100) : null;
  }

  return {
    rows,
    total,
    container_sales: summary.container_sales,
    scope: {
      includes_services: withServices,
      includes_unattributed_bonuses: summary.scope.includes_unattributed_bonuses,
      includes_unallocated_expenses: summary.scope.includes_unallocated_expenses
    }
  };
};

/** Todo el reporte sin paginar (para Exportar a Excel) */
const getExport = async (filters) => {
  const [summary, byProduct, orders, bonuses, expenses, activities] = await Promise.all([
    getSummary(filters),
    getByProduct(filters),
    getOrders(filters, { all: true }),
    getBonuses(filters, { all: true }),
    getExpenses(filters),
    getActivities(filters)
  ]);

  return {
    summary,
    by_product: byProduct,
    orders: orders.data,
    bonuses,
    expenses,
    activities
  };
};

module.exports = {
  normalizeFilters,
  computeMetrics,
  getSummary,
  getByProduct,
  getOrders,
  getOrderDetail,
  getBonuses,
  getExpenses,
  getFilterOptions,
  getActivities,
  getExport
};
