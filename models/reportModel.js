const pool = require('../config/db');
const customerCreditModel = require('./customerCreditModel');
const { buildLedger, summarizeCharges, toLimaDateStr, daysBetween } = require('../services/creditLedgerService');
const {
  PURCHASED_AT,
  PURCHASE_DAY,
  COMPLETED_ORDER,
  PURCHASE_LINES_FROM,
  GAS_PRODUCT,
  HABITUAL_PRICE,
  purchaseIntervalsSql
} = require('./sqlFragments/completedPurchases');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

// ============================================================
// REPORTES (Gerencia)
// Todas las cifras salen de las tablas operativas (pedidos, créditos,
// billetera Ganagas, clientes); nada se almacena aparte, así que cada
// reporte refleja al instante lo que se va registrando.
// Fechas: días calendario de Lima (UTC-5).
// ============================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');

const toNumber = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

/** Día de Lima de una columna timestamptz */
const limaDay = (column) => `(${column} AT TIME ZONE 'America/Lima')::date`;

const addDays = (dateStr, days) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
};

/**
 * Rango del reporte (por defecto: últimos 30 días) y agrupación automática:
 * hasta 31 días por día, hasta ~6 meses por semana, más por mes.
 */
const resolveRange = ({ date_from, date_to }) => {
  const today = toLimaDateStr();
  let to = date_to || today;
  let from = date_from || addDays(to, -29);
  if (from > to) [from, to] = [to, from];
  const days = daysBetween(from, to) + 1;
  const granularity = days <= 31 ? 'day' : days <= 186 ? 'week' : 'month';
  return { from, to, days, granularity };
};

/** Inicio del periodo (día / lunes de la semana / día 1 del mes) de una fecha "YYYY-MM-DD" */
const truncDate = (dateStr, granularity) => {
  if (granularity === 'day') return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (granularity === 'month') return `${y}-${pad2(m)}-01`;
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
  return addDays(dateStr, -((weekday + 6) % 7));
};

/** Lista de periodos del rango, para series sin huecos */
const listPeriods = ({ from, to, granularity }) => {
  const periods = [];
  let cursor = truncDate(from, granularity);
  while (cursor <= to) {
    periods.push(cursor);
    if (granularity === 'day') cursor = addDays(cursor, 1);
    else if (granularity === 'week') cursor = addDays(cursor, 7);
    else {
      const [y, m] = cursor.split('-').map(Number);
      cursor = m === 12 ? `${y + 1}-01-01` : `${y}-${pad2(m + 1)}-01`;
    }
  }
  return periods;
};

/** Expresión SQL del periodo de una columna timestamptz */
const periodSql = (column, granularity) =>
  `to_char(date_trunc('${granularity}', (${column} AT TIME ZONE 'America/Lima')), 'YYYY-MM-DD')`;

/**
 * Completa una serie: un elemento por periodo con los campos en 0 si no hubo datos.
 */
const fillSeries = (range, rows, fields) => {
  const byPeriod = new Map(rows.map((row) => [row.period, row]));
  return listPeriods(range).map((period) => {
    const row = byPeriod.get(period) || {};
    const item = { period };
    fields.forEach((field) => { item[field] = toNumber(row[field]); });
    return item;
  });
};

const rangeInfo = (range) => ({
  date_from: range.from,
  date_to: range.to,
  days: range.days,
  granularity: range.granularity
});

// ============================================================
// 1. COBRANZA Y COMPORTAMIENTO DE PAGO
// ============================================================

const AGING_BUCKETS = [
  { key: 'not_due', label: 'Por vencer', test: (c) => c.days_overdue === 0 },
  { key: 'd1_15', label: '1 a 15 días', test: (c) => c.days_overdue >= 1 && c.days_overdue <= 15 },
  { key: 'd16_30', label: '16 a 30 días', test: (c) => c.days_overdue >= 16 && c.days_overdue <= 30 },
  { key: 'd31_60', label: '31 a 60 días', test: (c) => c.days_overdue >= 31 && c.days_overdue <= 60 },
  { key: 'd60_plus', label: 'Más de 60 días', test: (c) => c.days_overdue > 60 }
];

/**
 * Puntualidad: créditos cancelados en el periodo (puntuales vs con retraso y
 * días de demora). Deuda pendiente, vencida y antigüedad: estado actual.
 */
const getPaymentBehaviorReport = async (filters) => {
  const range = resolveRange(filters);
  const behaviorFilter = ['PUNTUAL', 'DEMORA', 'RIESGO'].includes(filters.payment_behavior)
    ? filters.payment_behavior
    : null;

  const [customersResult, transactions] = await Promise.all([
    pool.query(`
      SELECT c.id, u.full_name, u.phone, c.payment_behavior, c.credit_limit, c.credit_days,
             c.pending_debt, c.status
      FROM customers c
      JOIN users u ON u.id = c.user_id
      WHERE c.status != 'deleted'
    `),
    customerCreditModel.getLedgerTransactions()
  ]);

  const customers = new Map(customersResult.rows.map((c) => [c.id, c]));
  const txByCustomer = new Map();
  transactions.forEach((tx) => {
    if (!txByCustomer.has(tx.customer_id)) txByCustomer.set(tx.customer_id, []);
    txByCustomer.get(tx.customer_id).push(tx);
  });

  const inRange = (dateStr) => dateStr >= range.from && dateStr <= range.to;
  const seriesMap = new Map();
  const aging = AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: 0, count: 0 }));
  const allPaidInRange = [];
  const allOpen = [];
  const rows = [];

  txByCustomer.forEach((txs, customerId) => {
    const customer = customers.get(customerId);
    if (!customer) return;
    if (behaviorFilter && customer.payment_behavior !== behaviorFilter) return;

    const { charges } = buildLedger(txs);
    const paidInRange = charges.filter((c) => c.status === 'PAGADO' && inRange(toLimaDateStr(c.paid_at)));
    const open = charges.filter((c) => c.status !== 'PAGADO');
    const periodSummary = summarizeCharges(paidInRange);
    const openSummary = summarizeCharges(open);
    const lastPayment = txs.filter((t) => t.transaction_type === 'ABONO')
      .reduce((max, t) => (!max || t.date_time_registration > max ? t.date_time_registration : max), null);

    allPaidInRange.push(...paidInRange);
    allOpen.push(...open);

    paidInRange.forEach((c) => {
      const period = truncDate(toLimaDateStr(c.paid_at), range.granularity);
      if (!seriesMap.has(period)) seriesMap.set(period, { on_time: 0, late: 0, late_days: [] });
      const bucket = seriesMap.get(period);
      if (c.punctuality === 'PUNTUAL') bucket.on_time += 1;
      else {
        bucket.late += 1;
        bucket.late_days.push(c.days_late);
      }
    });

    open.forEach((c) => {
      const index = AGING_BUCKETS.findIndex((b) => b.test(c));
      aging[index].amount = toNumber(aging[index].amount + c.pending_amount);
      aging[index].count += 1;
    });

    const pendingDebt = toNumber(customer.pending_debt);
    if (paidInRange.length === 0 && pendingDebt <= 0) return;
    rows.push({
      id: customer.id,
      full_name: customer.full_name,
      phone: customer.phone,
      status: customer.status,
      payment_behavior: customer.payment_behavior,
      payment_condition: toNumber(customer.credit_limit) > 0 ? 'CREDITO' : 'CONTADO',
      credit_limit: toNumber(customer.credit_limit),
      credit_days: customer.credit_days,
      paid_on_time: periodSummary.paid_on_time_count,
      paid_late: periodSummary.paid_late_count,
      on_time_rate: periodSummary.on_time_rate,
      avg_days_late: periodSummary.avg_days_late,
      pending_debt: pendingDebt,
      overdue_debt: openSummary.overdue_amount,
      max_days_overdue: openSummary.max_days_overdue,
      last_payment_date: lastPayment
    });
  });

  const totals = summarizeCharges(allPaidInRange);
  const openTotals = summarizeCharges(allOpen);
  const customersInScope = customersResult.rows.filter((c) => !behaviorFilter || c.payment_behavior === behaviorFilter);

  const distribution = ['PUNTUAL', 'DEMORA', 'RIESGO'].map((behavior) => {
    const list = customersResult.rows.filter((c) => c.payment_behavior === behavior);
    return {
      behavior,
      customers: list.length,
      debt: toNumber(list.reduce((sum, c) => sum + toNumber(c.pending_debt), 0))
    };
  });

  const series = listPeriods(range).map((period) => {
    const bucket = seriesMap.get(period);
    const lateDays = bucket?.late_days || [];
    return {
      period,
      on_time: bucket?.on_time || 0,
      late: bucket?.late || 0,
      avg_days_late: lateDays.length
        ? Math.round((lateDays.reduce((a, b) => a + b, 0) / lateDays.length) * 10) / 10
        : 0
    };
  });

  rows.sort((a, b) => b.overdue_debt - a.overdue_debt || b.pending_debt - a.pending_debt);

  return {
    range: rangeInfo(range),
    kpis: {
      pending_debt: toNumber(customersInScope.reduce((sum, c) => sum + toNumber(c.pending_debt), 0)),
      overdue_debt: openTotals.overdue_amount,
      customers_with_debt: customersInScope.filter((c) => toNumber(c.pending_debt) > 0).length,
      customers_overdue: rows.filter((r) => r.overdue_debt > 0).length,
      paid_on_time: totals.paid_on_time_count,
      paid_late: totals.paid_late_count,
      on_time_rate: totals.on_time_rate,
      avg_days_late: totals.avg_days_late,
      avg_days_to_pay: totals.avg_days_to_pay
    },
    distribution,
    series,
    aging,
    customers: rows
  };
};

// ============================================================
// 2. CRÉDITOS Y PAGOS
// ============================================================

const getCreditsReport = async (filters) => {
  const range = resolveRange(filters);
  const params = [range.from, range.to];
  const inRange = `${limaDay('t.date_time_registration')} BETWEEN $1::date AND $2::date AND t.status = 'active'`;
  const g = range.granularity;

  const listConditions = [inRange];
  const listParams = [...params];
  if (['CARGO', 'ABONO'].includes(filters.transaction_type)) {
    listParams.push(filters.transaction_type);
    listConditions.push(`t.transaction_type = $${listParams.length}`);
  }
  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  const addCreditParam = (value) => {
    listParams.push(value);
    return `$${listParams.length}`;
  };
  listConditions.push(...searchConditions(filters.search, addCreditParam,
    searchHaystackSql(customerSearchColumns('u', 'c'), 'o.order_number', 't.description')));
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 15, 1), 100);
  const page = Math.max(parseInt(filters.page, 10) || 1, 1);

  const [kpis, series, byMethod, byCollector, list, listCount] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(t.amount) FILTER (WHERE t.transaction_type = 'CARGO'), 0) AS charged,
        COUNT(*) FILTER (WHERE t.transaction_type = 'CARGO')::int AS charged_count,
        COALESCE(SUM(t.amount) FILTER (WHERE t.transaction_type = 'ABONO' AND t.origin <> 'AJUSTE_MANUAL'), 0) AS paid,
        COUNT(*) FILTER (WHERE t.transaction_type = 'ABONO' AND t.origin <> 'AJUSTE_MANUAL')::int AS paid_count,
        COALESCE(SUM(t.amount) FILTER (WHERE t.origin = 'AJUSTE_MANUAL' AND t.transaction_type = 'ABONO'), 0) AS adjustments_down,
        COALESCE(SUM(t.amount) FILTER (WHERE t.origin = 'AJUSTE_MANUAL' AND t.transaction_type = 'CARGO'), 0) AS adjustments_up,
        COUNT(DISTINCT t.customer_id)::int AS customers
      FROM customer_credit_transactions t
      WHERE ${inRange}
    `, params),
    pool.query(`
      SELECT
        ${periodSql('t.date_time_registration', g)} AS period,
        COALESCE(SUM(t.amount) FILTER (WHERE t.transaction_type = 'CARGO'), 0) AS charged,
        COALESCE(SUM(t.amount) FILTER (WHERE t.transaction_type = 'ABONO' AND t.origin <> 'AJUSTE_MANUAL'), 0) AS paid
      FROM customer_credit_transactions t
      WHERE ${inRange}
      GROUP BY 1
    `, params),
    pool.query(`
      SELECT COALESCE(t.payment_method, 'SIN_METODO') AS method, SUM(t.amount) AS amount, COUNT(*)::int AS count
      FROM customer_credit_transactions t
      WHERE ${inRange} AND t.transaction_type = 'ABONO' AND t.origin <> 'AJUSTE_MANUAL'
      GROUP BY 1
      ORDER BY 2 DESC
    `, params),
    pool.query(`
      SELECT COALESCE(u.full_name, 'Sin cobrador') AS name, r.code AS role, SUM(t.amount) AS amount, COUNT(*)::int AS count
      FROM customer_credit_transactions t
      LEFT JOIN users u ON u.id = t.collected_by
      LEFT JOIN roles r ON r.id = u.role_id
      WHERE ${inRange} AND t.transaction_type = 'ABONO' AND t.origin <> 'AJUSTE_MANUAL'
      GROUP BY 1, 2
      ORDER BY 3 DESC
      LIMIT 10
    `, params),
    pool.query(`
      SELECT
        t.id, t.customer_id, u.full_name AS customer_name, t.transaction_type, t.origin, t.amount,
        t.previous_debt, t.new_debt, t.payment_method, t.payment_behavior, t.description,
        t.date_time_registration, to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
        t.order_id, o.order_number,
        COALESCE(ucol.full_name, ureg.full_name) AS user_name
      FROM customer_credit_transactions t
      JOIN customers c ON c.id = t.customer_id
      JOIN users u ON u.id = c.user_id
      LEFT JOIN orders o ON o.id = t.order_id
      LEFT JOIN users ucol ON ucol.id = t.collected_by
      LEFT JOIN users ureg ON ureg.id = t.user_id_registration
      WHERE ${listConditions.join(' AND ')}
      ORDER BY t.date_time_registration DESC, t.id DESC
      LIMIT $${listParams.length + 1} OFFSET $${listParams.length + 2}
    `, [...listParams, limit, (page - 1) * limit]),
    pool.query(`
      SELECT COUNT(*)::int AS total
      FROM customer_credit_transactions t
      JOIN customers c ON c.id = t.customer_id
      JOIN users u ON u.id = c.user_id
      LEFT JOIN orders o ON o.id = t.order_id
      WHERE ${listConditions.join(' AND ')}
    `, listParams)
  ]);

  const k = kpis.rows[0];
  const charged = toNumber(k.charged);
  const paid = toNumber(k.paid);
  const total = listCount.rows[0].total;

  return {
    range: rangeInfo(range),
    kpis: {
      charged,
      charged_count: k.charged_count,
      paid,
      paid_count: k.paid_count,
      adjustments_down: toNumber(k.adjustments_down),
      adjustments_up: toNumber(k.adjustments_up),
      net_change: toNumber(charged + toNumber(k.adjustments_up) - paid - toNumber(k.adjustments_down)),
      collection_rate: charged > 0 ? Math.round((paid / charged) * 1000) / 10 : null,
      customers: k.customers
    },
    series: fillSeries(range, series.rows, ['charged', 'paid']),
    by_method: byMethod.rows.map((r) => ({ ...r, amount: toNumber(r.amount) })),
    by_collector: byCollector.rows.map((r) => ({ ...r, amount: toNumber(r.amount) })),
    transactions: {
      data: list.rows,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    }
  };
};

// ============================================================
// 3. BILLETERA GANAGAS
// ============================================================

/** Máximo de movimientos al exportar a Excel (all = true) */
const WALLET_EXPORT_LIMIT = 50000;

/**
 * @param {object} filters  date_from, date_to, type (earned|used), search, page, limit,
 *                          customer_id (acota TODO el reporte a un cliente),
 *                          all = 'true' (sin paginar, para Exportar a Excel)
 */
const getWalletReport = async (filters) => {
  const range = resolveRange(filters);
  const customerId = parseInt(filters.customer_id, 10) > 0 ? parseInt(filters.customer_id, 10) : null;
  const exportAll = filters.all === 'true' || filters.all === '1' || filters.all === true;
  const params = [range.from, range.to];
  if (customerId) params.push(customerId);
  const inRange = `${limaDay('gm.date_time_register')} BETWEEN $1::date AND $2::date AND gm.status = 1`
    + (customerId ? ' AND gm.customer_id = $3' : '');
  const g = range.granularity;

  // Saldo de hoy y ranking de saldos: del cliente elegido o de todos
  const customerParams = customerId ? [customerId] : [];
  const customerWhere = customerId ? 'AND c.id = $1' : '';

  const listConditions = [inRange];
  const listParams = [...params];
  if (filters.type === 'earned') listConditions.push('gm.amount > 0');
  if (filters.type === 'used') listConditions.push('gm.amount < 0');
  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  const addWalletParam = (value) => {
    listParams.push(value);
    return `$${listParams.length}`;
  };
  listConditions.push(...searchConditions(filters.search, addWalletParam,
    searchHaystackSql(customerSearchColumns('u', 'c'), 'o.order_number', 'gm.description')));
  const limit = exportAll ? WALLET_EXPORT_LIMIT : Math.min(Math.max(parseInt(filters.limit, 10) || 15, 1), 100);
  const page = exportAll ? 1 : Math.max(parseInt(filters.page, 10) || 1, 1);

  const [balance, kpis, series, byType, topBalances, topEarners, list, listCount, customer] = await Promise.all([
    pool.query(`
      SELECT
        COALESCE(SUM(c.ganagas_balance), 0) AS circulating,
        COUNT(*) FILTER (WHERE c.ganagas_balance > 0)::int AS customers_with_balance
      FROM customers c
      WHERE c.status != 'deleted' ${customerWhere}
    `, customerParams),
    pool.query(`
      SELECT
        COALESCE(SUM(gm.amount) FILTER (WHERE gm.amount > 0), 0) AS earned,
        COALESCE(-SUM(gm.amount) FILTER (WHERE gm.amount < 0), 0) AS used,
        COUNT(*)::int AS movements,
        COUNT(DISTINCT gm.customer_id) FILTER (WHERE gm.amount < 0)::int AS customers_redeeming
      FROM ganagas_movements gm
      WHERE ${inRange}
    `, params),
    pool.query(`
      SELECT
        ${periodSql('gm.date_time_register', g)} AS period,
        COALESCE(SUM(gm.amount) FILTER (WHERE gm.amount > 0), 0) AS earned,
        COALESCE(-SUM(gm.amount) FILTER (WHERE gm.amount < 0), 0) AS used
      FROM ganagas_movements gm
      WHERE ${inRange}
      GROUP BY 1
    `, params),
    pool.query(`
      SELECT
        gm.bonus_type,
        COALESCE(SUM(gm.amount) FILTER (WHERE gm.amount > 0), 0) AS earned,
        COALESCE(-SUM(gm.amount) FILTER (WHERE gm.amount < 0), 0) AS used,
        COUNT(*)::int AS count
      FROM ganagas_movements gm
      WHERE ${inRange}
      GROUP BY 1
      ORDER BY 2 DESC, 3 DESC
    `, params),
    pool.query(`
      SELECT c.id, u.full_name, c.ganagas_balance AS balance
      FROM customers c
      JOIN users u ON u.id = c.user_id
      WHERE c.status != 'deleted' AND c.ganagas_balance > 0 ${customerWhere}
      ORDER BY c.ganagas_balance DESC
      LIMIT 10
    `, customerParams),
    pool.query(`
      SELECT c.id, u.full_name,
        COALESCE(SUM(gm.amount) FILTER (WHERE gm.amount > 0), 0) AS earned,
        COALESCE(-SUM(gm.amount) FILTER (WHERE gm.amount < 0), 0) AS used
      FROM ganagas_movements gm
      JOIN customers c ON c.id = gm.customer_id
      JOIN users u ON u.id = c.user_id
      WHERE ${inRange}
      GROUP BY c.id, u.full_name
      ORDER BY 3 DESC
      LIMIT 10
    `, params),
    pool.query(`
      SELECT
        gm.id, gm.customer_id, u.full_name AS customer_name, gm.bonus_type, gm.amount,
        gm.previous_balance, gm.new_balance, gm.description, gm.date_time_register,
        gm.order_id, o.order_number, gm.related_customer_id, ru.full_name AS related_customer_name,
        c.address AS customer_address, c.district AS customer_district, u.phone AS customer_phone
      FROM ganagas_movements gm
      JOIN customers c ON c.id = gm.customer_id
      JOIN users u ON u.id = c.user_id
      LEFT JOIN orders o ON o.id = gm.order_id
      LEFT JOIN customers rc ON rc.id = gm.related_customer_id
      LEFT JOIN users ru ON ru.id = rc.user_id
      WHERE ${listConditions.join(' AND ')}
      ORDER BY gm.date_time_register DESC, gm.id DESC
      LIMIT $${listParams.length + 1} OFFSET $${listParams.length + 2}
    `, [...listParams, limit, (page - 1) * limit]),
    pool.query(`
      SELECT COUNT(*)::int AS total
      FROM ganagas_movements gm
      JOIN customers c ON c.id = gm.customer_id
      JOIN users u ON u.id = c.user_id
      LEFT JOIN orders o ON o.id = gm.order_id
      WHERE ${listConditions.join(' AND ')}
    `, listParams),
    customerId
      ? pool.query(`
          SELECT c.id, u.full_name, u.phone, c.address, c.district, c.ganagas_balance AS balance
          FROM customers c
          JOIN users u ON u.id = c.user_id
          WHERE c.id = $1
        `, [customerId])
      : Promise.resolve({ rows: [] })
  ]);

  const k = kpis.rows[0];
  const total = listCount.rows[0].total;

  const selectedCustomer = customer.rows[0];

  return {
    range: rangeInfo(range),
    customer: selectedCustomer ? { ...selectedCustomer, balance: toNumber(selectedCustomer.balance) } : null,
    kpis: {
      circulating: toNumber(balance.rows[0].circulating),
      customers_with_balance: balance.rows[0].customers_with_balance,
      earned: toNumber(k.earned),
      used: toNumber(k.used),
      net: toNumber(toNumber(k.earned) - toNumber(k.used)),
      movements: k.movements,
      customers_redeeming: k.customers_redeeming
    },
    series: fillSeries(range, series.rows, ['earned', 'used']),
    by_type: byType.rows.map((r) => ({ ...r, earned: toNumber(r.earned), used: toNumber(r.used) })),
    top_balances: topBalances.rows.map((r) => ({ ...r, balance: toNumber(r.balance) })),
    top_earners: topEarners.rows.map((r) => ({ ...r, earned: toNumber(r.earned), used: toNumber(r.used) })),
    movements: {
      data: list.rows,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) }
    }
  };
};

// ============================================================
// 4. CLIENTES
// ============================================================

const getCustomersReport = async (filters) => {
  const range = resolveRange(filters);
  const params = [range.from, range.to];
  const registeredInRange = `c.status != 'deleted' AND ${limaDay('c.date_time_registration')} BETWEEN $1::date AND $2::date`;
  const g = range.granularity;

  const [kpis, series, byRegistrar, byRole, byType, byLevel, byBehavior, byCondition, byDistrict, topBuyers] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE c.status = 'active')::int AS active,
        COUNT(*) FILTER (WHERE c.status = 'inactive')::int AS inactive,
        COUNT(*) FILTER (WHERE ${limaDay('c.date_time_registration')} BETWEEN $1::date AND $2::date)::int AS new_customers,
        COUNT(*) FILTER (WHERE c.credit_limit > 0)::int AS with_credit,
        COUNT(*) FILTER (
          WHERE c.status = 'active' AND COALESCE(lp.last_purchase, c.date_time_registration) < NOW() - INTERVAL '30 days'
        )::int AS without_recent_purchase,
        COUNT(*) FILTER (WHERE lp.last_purchase IS NULL)::int AS never_purchased
      FROM customers c
      LEFT JOIN (
        SELECT customer_id, MAX(order_datetime) AS last_purchase
        FROM orders
        WHERE order_status NOT IN ('CANCELADO', 'DELETED') AND status = 1
        GROUP BY customer_id
      ) lp ON lp.customer_id = c.id
      WHERE c.status != 'deleted'
    `, params),
    pool.query(`
      SELECT ${periodSql('c.date_time_registration', g)} AS period, COUNT(*)::int AS registered
      FROM customers c
      WHERE ${registeredInRange}
      GROUP BY 1
    `, params),
    pool.query(`
      SELECT
        c.user_id_registration AS user_id,
        COALESCE(u.full_name, 'Auto-registro (app del cliente)') AS name,
        COALESCE(c.registration_role, 'CLIENTE') AS role,
        COUNT(*)::int AS count
      FROM customers c
      LEFT JOIN users u ON u.id = c.user_id_registration
      WHERE ${registeredInRange}
      GROUP BY 1, 2, 3
      ORDER BY 4 DESC
    `, params),
    pool.query(`
      SELECT COALESCE(c.registration_role, 'CLIENTE') AS role, COUNT(*)::int AS count
      FROM customers c
      WHERE ${registeredInRange}
      GROUP BY 1
      ORDER BY 2 DESC
    `, params),
    pool.query(`SELECT customer_type AS key, COUNT(*)::int AS count FROM customers WHERE status != 'deleted' GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT loyalty_level AS key, COUNT(*)::int AS count FROM customers WHERE status != 'deleted' GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`SELECT payment_behavior AS key, COUNT(*)::int AS count FROM customers WHERE status != 'deleted' GROUP BY 1 ORDER BY 2 DESC`),
    pool.query(`
      SELECT CASE WHEN credit_limit > 0 THEN 'CREDITO' ELSE 'CONTADO' END AS key, COUNT(*)::int AS count
      FROM customers WHERE status != 'deleted' GROUP BY 1 ORDER BY 2 DESC
    `),
    pool.query(`
      SELECT COALESCE(NULLIF(TRIM(district), ''), 'Sin distrito') AS key, COUNT(*)::int AS count
      FROM customers WHERE status != 'deleted'
      GROUP BY 1 ORDER BY 2 DESC LIMIT 8
    `),
    pool.query(`
      SELECT c.id, u.full_name, c.payment_behavior,
        COUNT(o.id)::int AS orders, COALESCE(SUM(o.total), 0) AS amount
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      JOIN users u ON u.id = c.user_id
      WHERE o.status = 1 AND o.order_status = 'ENTREGADO'
        AND ${limaDay('o.delivery_datetime')} BETWEEN $1::date AND $2::date
      GROUP BY c.id, u.full_name, c.payment_behavior
      ORDER BY 5 DESC
      LIMIT 10
    `, params)
  ]);

  return {
    range: rangeInfo(range),
    kpis: kpis.rows[0],
    series: fillSeries(range, series.rows, ['registered']),
    by_registrar: byRegistrar.rows,
    by_role: byRole.rows,
    by_type: byType.rows,
    by_level: byLevel.rows,
    by_behavior: byBehavior.rows,
    by_condition: byCondition.rows,
    by_district: byDistrict.rows,
    top_buyers: topBuyers.rows.map((r) => ({ ...r, amount: toNumber(r.amount) }))
  };
};

// ============================================================
// 5. VENTAS Y PEDIDOS
// ============================================================

const getSalesReport = async (filters) => {
  const range = resolveRange(filters);
  const params = [range.from, range.to];
  // Ventas: pedidos entregados, por fecha de entrega
  const delivered = `o.status = 1 AND o.order_status = 'ENTREGADO' AND ${limaDay('o.delivery_datetime')} BETWEEN $1::date AND $2::date`;
  // Pedidos registrados en el periodo (cualquier estado), por fecha del pedido
  const created = `o.status = 1 AND o.order_status <> 'DELETED' AND ${limaDay('o.order_datetime')} BETWEEN $1::date AND $2::date`;
  const g = range.granularity;

  const [kpis, created_kpis, series, byMethod, topProducts, byDeliverer, byStatus, byHour] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS delivered_orders,
        COALESCE(SUM(o.total), 0) AS sales,
        COALESCE(AVG(o.total), 0) AS avg_ticket,
        COALESCE(SUM(o.ganagas_balance_used), 0) AS ganagas_used,
        COUNT(DISTINCT o.customer_id)::int AS customers,
        -- Tiempo típico de entrega (mediana): pedidos inmediatos, del registro a la entrega
        percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (o.delivery_datetime - o.order_datetime)) / 60)
          FILTER (WHERE o.scheduled_at IS NULL AND o.delivery_datetime > o.order_datetime) AS median_delivery_minutes
      FROM orders o
      WHERE ${delivered}
    `, params),
    pool.query(`
      SELECT
        COUNT(*)::int AS orders,
        COUNT(*) FILTER (WHERE o.order_status = 'CANCELADO')::int AS cancelled
      FROM orders o
      WHERE ${created}
    `, params),
    pool.query(`
      SELECT ${periodSql('o.delivery_datetime', g)} AS period, COALESCE(SUM(o.total), 0) AS sales, COUNT(*)::int AS orders
      FROM orders o
      WHERE ${delivered}
      GROUP BY 1
    `, params),
    pool.query(`
      SELECT method, SUM(amount) AS amount, COUNT(DISTINCT order_id)::int AS orders
      FROM (
        SELECT o.id AS order_id, UPPER(p->>'method') AS method, (p->>'amount')::numeric AS amount
        FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(o.mixed_payment_details::jsonb) p
        WHERE ${delivered}
          AND COALESCE(o.actual_payment_method, o.payment_method::text) = 'MIXTO'
          AND jsonb_typeof(o.mixed_payment_details::jsonb) = 'array'
        UNION ALL
        SELECT o.id, COALESCE(o.actual_payment_method, o.payment_method::text), o.total
        FROM orders o
        WHERE ${delivered}
          AND NOT (
            COALESCE(o.actual_payment_method, o.payment_method::text) = 'MIXTO'
            AND jsonb_typeof(o.mixed_payment_details::jsonb) = 'array'
          )
      ) x
      WHERE amount > 0
      GROUP BY method
      ORDER BY 2 DESC
    `, params),
    pool.query(`
      SELECT p.id, p.name, p.product_type,
        SUM(od.quantity) AS quantity, SUM(od.subtotal) AS amount
      FROM order_details od
      JOIN orders o ON o.id = od.order_id
      JOIN products p ON p.id = od.product_id
      WHERE ${delivered} AND od.status = 1
      GROUP BY p.id, p.name, p.product_type
      ORDER BY 5 DESC
      LIMIT 10
    `, params),
    pool.query(`
      SELECT COALESCE(u.full_name, 'Sin repartidor') AS name, COUNT(*)::int AS orders, COALESCE(SUM(o.total), 0) AS amount
      FROM orders o
      LEFT JOIN users u ON u.id = o.deliverer_id
      WHERE ${delivered}
      GROUP BY 1
      ORDER BY 2 DESC
      LIMIT 10
    `, params),
    pool.query(`
      SELECT o.order_status AS status, COUNT(*)::int AS count
      FROM orders o
      WHERE ${created}
      GROUP BY 1
      ORDER BY 2 DESC
    `, params),
    pool.query(`
      SELECT EXTRACT(HOUR FROM (o.order_datetime AT TIME ZONE 'America/Lima'))::int AS hour, COUNT(*)::int AS orders
      FROM orders o
      WHERE ${created}
      GROUP BY 1
    `, params)
  ]);

  const k = kpis.rows[0];
  const c = created_kpis.rows[0];
  const hours = new Map(byHour.rows.map((r) => [r.hour, r.orders]));
  const methods = byMethod.rows.map((r) => ({ ...r, amount: toNumber(r.amount) }));

  return {
    range: rangeInfo(range),
    kpis: {
      delivered_orders: k.delivered_orders,
      sales: toNumber(k.sales),
      avg_ticket: toNumber(k.avg_ticket),
      ganagas_used: toNumber(k.ganagas_used),
      // Lo vendido a crédito (incluye la parte a crédito de pagos mixtos)
      credit_sales: methods.find((m) => m.method === 'CREDITO')?.amount || 0,
      customers: k.customers,
      median_delivery_minutes: k.median_delivery_minutes === null ? null : Math.round(parseFloat(k.median_delivery_minutes)),
      orders: c.orders,
      cancelled: c.cancelled,
      cancellation_rate: c.orders > 0 ? Math.round((c.cancelled / c.orders) * 1000) / 10 : null
    },
    series: fillSeries(range, series.rows, ['sales', 'orders']),
    by_method: methods,
    top_products: topProducts.rows.map((r) => ({ ...r, quantity: toNumber(r.quantity), amount: toNumber(r.amount) })),
    by_deliverer: byDeliverer.rows.map((r) => ({ ...r, amount: toNumber(r.amount) })),
    by_status: byStatus.rows,
    by_hour: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hours.get(hour) || 0 }))
  };
};

// ============================================================
// FRECUENCIA DE COMPRA (tiempo promedio entre compras de gas)
// Solo compras completadas (pedidos ENTREGADOS) dentro del periodo.
// ============================================================

const FREQUENCY_BUCKETS = [
  { key: '0-7', label: 'Hasta 7 días', max: 7 },
  { key: '8-15', label: '8 a 15 días', max: 15 },
  { key: '16-30', label: '16 a 30 días', max: 30 },
  { key: '31-60', label: '31 a 60 días', max: 60 },
  { key: '61+', label: 'Más de 60 días', max: Infinity }
];

/** Ritmo respecto a su propio promedio (igual que la ficha del cliente) */
const purchaseRhythm = (daysSince, avgDays) => {
  if (!avgDays) return 'SIN_DATOS';
  const ratio = daysSince / avgDays;
  if (ratio < 0.8) return 'AL_DIA';
  if (ratio <= 1.25) return 'POR_COMPRAR';
  return 'ATRASADO';
};

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return toNumber(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
};

const getPurchaseFrequencyReport = async (filters) => {
  const range = resolveRange(filters);
  const params = [range.from, range.to];
  const inRange = `AND ${PURCHASE_DAY} BETWEEN $1::date AND $2::date`;
  const today = toLimaDateStr();
  const reference = range.to < today ? range.to : today;

  const [intervals, habitual] = await Promise.all([
    pool.query(`
      SELECT i.*, u.full_name, u.phone, c.address, c.district, c.payment_behavior,
        (
          SELECT COUNT(DISTINCT o.id)::int
          ${PURCHASE_LINES_FROM}
          WHERE ${COMPLETED_ORDER} AND ${GAS_PRODUCT} AND o.customer_id = i.customer_id ${inRange}
        ) AS orders
      FROM (${purchaseIntervalsSql(inRange)}) i
      JOIN customers c ON c.id = i.customer_id
      JOIN users u ON u.id = c.user_id
    `, params),
    pool.query(`
      SELECT DISTINCT ON (o.customer_id) o.customer_id, p.id AS product_id, p.name, p.image_path
      ${PURCHASE_LINES_FROM}
      WHERE ${COMPLETED_ORDER} AND ${GAS_PRODUCT} ${inRange}
      GROUP BY o.customer_id, p.id, p.name, p.image_path
      ORDER BY o.customer_id, SUM(od.quantity) DESC, COUNT(DISTINCT o.id) DESC, p.id
    `, params)
  ]);

  const habitualByCustomer = new Map(habitual.rows.map((r) => [r.customer_id, r]));
  const rows = intervals.rows.map((r) => {
    const avg = r.avg_gap !== null ? toNumber(r.avg_gap) : null;
    const daysSince = Math.max(daysBetween(r.last_day, reference), 0);
    const next = avg ? addDays(r.last_day, Math.round(avg)) : null;
    const product = habitualByCustomer.get(r.customer_id);
    return {
      customer_id: r.customer_id,
      full_name: r.full_name,
      phone: r.phone,
      address: r.address,
      district: r.district,
      payment_behavior: r.payment_behavior,
      orders: r.orders,
      purchase_days: r.purchase_days,
      first_day: r.first_day,
      last_day: r.last_day,
      avg_days: avg,
      min_days: r.min_gap,
      max_days: r.max_gap,
      days_since_last: daysSince,
      next_purchase_date: next,
      status: purchaseRhythm(daysSince, avg),
      habitual_product: product ? { product_id: product.product_id, name: product.name, image_path: product.image_path } : null
    };
  }).sort((a, b) => {
    // Primero los que ya deberían haber vuelto a comprar
    const order = { ATRASADO: 0, POR_COMPRAR: 1, AL_DIA: 2, SIN_DATOS: 3 };
    return order[a.status] - order[b.status] || (b.days_since_last - a.days_since_last);
  });

  const measurable = rows.filter((r) => r.avg_days !== null);
  const avgValues = measurable.map((r) => r.avg_days);
  const countStatus = (status) => rows.filter((r) => r.status === status).length;

  return {
    range: rangeInfo(range),
    reference_date: reference,
    kpis: {
      customers: rows.length,
      measurable: measurable.length,
      single_purchase: rows.length - measurable.length,
      avg_days: avgValues.length ? toNumber(avgValues.reduce((a, b) => a + b, 0) / avgValues.length) : null,
      median_days: median(avgValues),
      overdue: countStatus('ATRASADO'),
      due: countStatus('POR_COMPRAR'),
      on_track: countStatus('AL_DIA')
    },
    distribution: FREQUENCY_BUCKETS.map((bucket, index) => {
      const min = index === 0 ? 0 : FREQUENCY_BUCKETS[index - 1].max + 1;
      return {
        key: bucket.key,
        label: bucket.label,
        count: measurable.filter((r) => r.avg_days >= min && r.avg_days <= bucket.max).length
      };
    }),
    rows
  };
};

// ============================================================
// PRODUCTOS QUE MÁS COMPRA CADA CLIENTE
// ============================================================

const PRODUCT_TYPES = ['BALON_GAS', 'BIDON_AGUA', 'ACCESORIO'];

const getCustomerProductsReport = async (filters) => {
  const range = resolveRange(filters);
  const params = [range.from, range.to];
  let typeFilter = '';
  if (PRODUCT_TYPES.includes(filters.product_type)) {
    params.push(filters.product_type);
    typeFilter = `AND p.product_type = $${params.length}`;
  }
  const where = `WHERE ${COMPLETED_ORDER} AND ${PURCHASE_DAY} BETWEEN $1::date AND $2::date ${typeFilter}`;

  const result = await pool.query(`
    WITH lines AS (
      SELECT o.customer_id, p.id AS product_id, p.name, p.image_path, p.product_type, b.name AS brand_name,
        SUM(od.quantity) AS units,
        SUM(od.subtotal) AS amount,
        COUNT(DISTINCT o.id)::int AS orders,
        MAX(${PURCHASED_AT}) AS last_at,
        ${HABITUAL_PRICE} AS habitual_price
      ${PURCHASE_LINES_FROM}
      ${where}
      GROUP BY o.customer_id, p.id, p.name, p.image_path, p.product_type, b.name
    ),
    customer_orders AS (
      SELECT o.customer_id, COUNT(DISTINCT o.id)::int AS orders
      ${PURCHASE_LINES_FROM}
      ${where}
      GROUP BY o.customer_id
    ),
    ranked AS (
      SELECT l.*,
        ROW_NUMBER() OVER (PARTITION BY l.customer_id ORDER BY l.units DESC, l.orders DESC, l.last_at DESC) AS rn,
        SUM(l.units) OVER (PARTITION BY l.customer_id) AS total_units,
        SUM(l.amount) OVER (PARTITION BY l.customer_id) AS total_amount,
        COUNT(*) OVER (PARTITION BY l.customer_id)::int AS variety
      FROM lines l
    )
    SELECT r.*, co.orders AS customer_orders, u.full_name, u.phone, c.address, c.district, c.payment_behavior
    FROM ranked r
    JOIN customer_orders co ON co.customer_id = r.customer_id
    JOIN customers c ON c.id = r.customer_id
    JOIN users u ON u.id = c.user_id
    WHERE r.rn <= 3
    ORDER BY r.total_units DESC, r.customer_id, r.rn
  `, params);

  const customers = new Map();
  result.rows.forEach((row) => {
    if (!customers.has(row.customer_id)) {
      customers.set(row.customer_id, {
        customer_id: row.customer_id,
        full_name: row.full_name,
        phone: row.phone,
        address: row.address,
        district: row.district,
        payment_behavior: row.payment_behavior,
        orders: row.customer_orders,
        total_units: toNumber(row.total_units),
        total_amount: toNumber(row.total_amount),
        variety: row.variety,
        products: []
      });
    }
    const customer = customers.get(row.customer_id);
    customer.products.push({
      product_id: row.product_id,
      name: row.name,
      brand_name: row.brand_name,
      product_type: row.product_type,
      image_path: row.image_path,
      units: toNumber(row.units),
      amount: toNumber(row.amount),
      orders: row.orders,
      habitual_price: toNumber(row.habitual_price),
      share_percent: customer.total_units > 0 ? toNumber((toNumber(row.units) / customer.total_units) * 100) : 0
    });
  });

  const rows = [...customers.values()];

  // Producto habitual de más clientes
  const favorites = new Map();
  rows.forEach((customer) => {
    const top = customer.products[0];
    if (!top) return;
    const entry = favorites.get(top.product_id) || { product_id: top.product_id, name: top.name, image_path: top.image_path, customers: 0, units: 0 };
    entry.customers += 1;
    entry.units += top.units;
    favorites.set(top.product_id, entry);
  });
  const favoriteList = [...favorites.values()].sort((a, b) => b.customers - a.customers || b.units - a.units);

  return {
    range: rangeInfo(range),
    product_type: typeFilter ? filters.product_type : null,
    kpis: {
      customers: rows.length,
      total_units: toNumber(rows.reduce((sum, r) => sum + r.total_units, 0)),
      loyal_customers: rows.filter((r) => r.products[0] && r.products[0].share_percent >= 80).length,
      top_favorite: favoriteList[0] || null
    },
    favorites: favoriteList.slice(0, 8),
    rows
  };
};

module.exports = {
  getPaymentBehaviorReport,
  getCreditsReport,
  getWalletReport,
  getCustomersReport,
  getSalesReport,
  getPurchaseFrequencyReport,
  getCustomerProductsReport
};
