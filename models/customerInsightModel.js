const pool = require('../config/db');
const customerModel = require('./customerModel');
const customerHistoryModel = require('./customerHistoryModel');
const customerCreditModel = require('./customerCreditModel');
const creditRiskService = require('../services/creditRiskService');
const { toLimaDateStr, daysBetween } = require('../services/creditLedgerService');
const {
  PURCHASED_AT,
  PURCHASE_DAY,
  COMPLETED_ORDER,
  PURCHASE_LINES_FROM,
  GAS_PRODUCT,
  HABITUAL_PRICE,
  purchaseIntervalsSql
} = require('./sqlFragments/completedPurchases');

// ============================================================
// VISTA 360 DEL CLIENTE
// Lecturas consolidadas para la ficha del cliente: perfil, crédito,
// pedidos, billetera Ganagas y préstamos de envases.
// ============================================================

const LIMA_DAY = (column) => `(${column} AT TIME ZONE 'America/Lima')::date`;

const paginate = ({ page = 1, limit = 20 }) => {
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 200);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  return { limit: safeLimit, page: safePage, offset: (safePage - 1) * safeLimit };
};

const pageInfo = ({ page, limit }, total) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit)
});

const toNumber = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

const addDays = (dateStr, days) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
};

/**
 * Ritmo de compra respecto a su promedio:
 *   AL_DIA       aún no le toca (menos del 80% de su intervalo habitual)
 *   POR_COMPRAR  le toca por estos días (80%–125%)
 *   ATRASADO     ya pasó bastante más de lo habitual (>125%)
 */
const purchaseRhythm = (daysElapsed, avgDays) => {
  if (!avgDays || daysElapsed === null) return 'SIN_DATOS';
  const ratio = daysElapsed / avgDays;
  if (ratio < 0.8) return 'AL_DIA';
  if (ratio <= 1.25) return 'POR_COMPRAR';
  return 'ATRASADO';
};

const mapProduct = (row, totalUnits) => ({
  product_id: row.product_id,
  name: row.name,
  brand_name: row.brand_name,
  balloon_type: row.balloon_type,
  capacity: row.capacity !== null ? toNumber(row.capacity) : null,
  image_path: row.image_path,
  sale_price: toNumber(row.sale_price),
  habitual_price: toNumber(row.habitual_price),
  orders_count: row.orders_count,
  units: toNumber(row.units),
  share_percent: totalUnits > 0 ? Math.round((toNumber(row.units) / totalUnits) * 1000) / 10 : 0,
  last_purchased_at: row.last_purchased_at
});

/**
 * Hábitos de compra de gas del cliente (solo pedidos ENTREGADOS):
 * última compra con su detalle, días transcurridos, frecuencia promedio,
 * balón habitual (el que más unidades compró) y sus productos habituales.
 */
const getPurchaseInsight = async (customerId) => {
  const [products, totals, lastOrder, intervals] = await Promise.all([
    pool.query(`
      SELECT p.id AS product_id, p.name, p.image_path, p.balloon_type, p.capacity, p.sale_price,
        b.name AS brand_name,
        COUNT(DISTINCT o.id)::int AS orders_count,
        SUM(od.quantity) AS units,
        MAX(${PURCHASED_AT}) AS last_purchased_at,
        ${HABITUAL_PRICE} AS habitual_price
      ${PURCHASE_LINES_FROM}
      WHERE ${COMPLETED_ORDER} AND ${GAS_PRODUCT} AND o.customer_id = $1
      GROUP BY p.id, p.name, p.image_path, p.balloon_type, p.capacity, p.sale_price, b.name
      ORDER BY SUM(od.quantity) DESC, COUNT(DISTINCT o.id) DESC, MAX(${PURCHASED_AT}) DESC
      LIMIT 5
    `, [customerId]),
    pool.query(`
      SELECT COUNT(DISTINCT o.id)::int AS orders, COALESCE(SUM(od.quantity), 0) AS units
      ${PURCHASE_LINES_FROM}
      WHERE ${COMPLETED_ORDER} AND ${GAS_PRODUCT} AND o.customer_id = $1
    `, [customerId]),
    pool.query(`
      SELECT o.id, o.order_number, ${PURCHASED_AT} AS purchased_at,
        to_char(${PURCHASE_DAY}, 'YYYY-MM-DD') AS purchase_day,
        o.total, o.is_credit,
        COALESCE(o.actual_payment_method, o.payment_method::text) AS payment_method
      FROM orders o
      WHERE ${COMPLETED_ORDER} AND o.customer_id = $1
        AND EXISTS (
          SELECT 1 FROM order_details od JOIN products p ON p.id = od.product_id
          WHERE od.order_id = o.id AND od.status = 1 AND ${GAS_PRODUCT}
        )
      ORDER BY ${PURCHASED_AT} DESC, o.id DESC
      LIMIT 1
    `, [customerId]),
    pool.query(purchaseIntervalsSql('AND o.customer_id = $1'), [customerId])
  ]);

  const last = lastOrder.rows[0];
  if (!last) {
    return {
      has_history: false,
      total_orders: 0,
      total_units: 0,
      last_purchase: null,
      frequency: { purchase_days: 0, avg_days: null, status: 'SIN_DATOS' },
      habitual: null,
      products: []
    };
  }

  const items = await pool.query(`
    SELECT od.product_id, p.name, p.image_path, p.product_type, od.quantity, od.unit_price, od.subtotal,
      COALESCE(od.includes_container, false) AS includes_container
    FROM order_details od
    JOIN products p ON p.id = od.product_id
    WHERE od.order_id = $1 AND od.status = 1
    ORDER BY od.id
  `, [last.id]);

  const totalUnits = toNumber(totals.rows[0]?.units);
  const productList = products.rows.map((row) => mapProduct(row, totalUnits));
  const interval = intervals.rows[0] || {};
  const avgDays = interval.avg_gap !== null && interval.avg_gap !== undefined ? toNumber(interval.avg_gap) : null;
  const today = toLimaDateStr();
  const daysElapsed = Math.max(daysBetween(last.purchase_day, today), 0);
  const nextPurchaseDate = avgDays ? addDays(last.purchase_day, Math.round(avgDays)) : null;

  return {
    has_history: true,
    total_orders: totals.rows[0]?.orders || 0,
    total_units: totalUnits,
    first_purchase_date: interval.first_day || last.purchase_day,
    last_purchase: {
      order_id: last.id,
      order_number: last.order_number,
      purchased_at: last.purchased_at,
      date: last.purchase_day,
      days_elapsed: daysElapsed,
      total: toNumber(last.total),
      payment_method: last.payment_method,
      is_credit: last.is_credit,
      items: items.rows.map((item) => ({
        ...item,
        quantity: toNumber(item.quantity),
        unit_price: toNumber(item.unit_price),
        subtotal: toNumber(item.subtotal)
      }))
    },
    frequency: {
      purchase_days: interval.purchase_days || 1,
      avg_days: avgDays,
      min_days: interval.min_gap ?? null,
      max_days: interval.max_gap ?? null,
      next_purchase_date: nextPurchaseDate,
      days_until_next: nextPurchaseDate ? daysBetween(today, nextPurchaseDate) : null,
      status: purchaseRhythm(daysElapsed, avgDays)
    },
    habitual: productList[0] || null,
    products: productList
  };
};

/**
 * Contexto del cliente para registrar un pedido (Base / Gerencia):
 * comportamiento de pago, crédito efectivo (el riesgo lo bloquea) y hábitos
 * de compra. Es informativo: nunca impide generar el pedido.
 */
const getOrderContext = async (customerId) => {
  const customer = await customerModel.getById(customerId);
  if (!customer) return null;
  const purchases = await getPurchaseInsight(customerId);

  const creditLimit = toNumber(customer.credit_limit);
  const pendingDebt = toNumber(customer.pending_debt);
  const isRisk = customer.payment_behavior === 'RIESGO';

  return {
    customer_id: customer.id,
    payment_behavior: customer.payment_behavior,
    risk: isRisk
      ? { source: customer.risk_source, since: customer.risk_since, reason: customer.risk_reason }
      : null,
    credit: {
      credit_limit: creditLimit,
      pending_debt: pendingDebt,
      overdue_debt: toNumber(customer.overdue_debt),
      available_credit: isRisk ? 0 : Math.max(creditLimit - pendingDebt, 0),
      credit_blocked: isRisk
    },
    purchases
  };
};

/**
 * Ficha del cliente: datos, registro/actualización, crédito, compras,
 * billetera y envases.
 */
const getProfile = async (customerId) => {
  const customer = await customerModel.getById(customerId);
  if (!customer) return null;

  const [lastEntry, ledger, orderStats, wallet, loans, purchases, risk] = await Promise.all([
    customerHistoryModel.getLastEntry(customerId),
    customerCreditModel.getCustomerLedger(customerId),
    pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE order_status = 'ENTREGADO')::int AS delivered_orders,
        COUNT(*) FILTER (WHERE order_status IN ('PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO'))::int AS open_orders,
        COUNT(*) FILTER (WHERE order_status = 'CANCELADO')::int AS cancelled_orders,
        COALESCE(SUM(total) FILTER (WHERE order_status = 'ENTREGADO'), 0) AS total_spent,
        COALESCE(AVG(total) FILTER (WHERE order_status = 'ENTREGADO'), 0) AS avg_ticket,
        COUNT(*) FILTER (WHERE order_status = 'ENTREGADO' AND is_credit = true)::int AS credit_orders,
        MIN(order_datetime) FILTER (WHERE order_status = 'ENTREGADO') AS first_order_date,
        MAX(order_datetime) FILTER (WHERE order_status NOT IN ('CANCELADO', 'DELETED')) AS last_order_date
      FROM orders
      WHERE customer_id = $1 AND status = 1
    `, [customerId]),
    pool.query(`
      SELECT
        COALESCE(SUM(amount) FILTER (WHERE amount > 0), 0) AS total_earned,
        COALESCE(-SUM(amount) FILTER (WHERE amount < 0), 0) AS total_used,
        COUNT(*)::int AS movements_count
      FROM ganagas_movements
      WHERE customer_id = $1 AND status = 1
    `, [customerId]),
    pool.query(`
      SELECT
        COALESCE(SUM(quantity - quantity_returned) FILTER (WHERE debt_type = 'NOS_DEBEN'), 0)::int AS pending_containers,
        COUNT(*)::int AS open_loans
      FROM customer_loans
      WHERE customer_id = $1 AND status IN (1, 2)
    `, [customerId]),
    getPurchaseInsight(customerId),
    creditRiskService.getCustomerRisk(customerId)
  ]);

  const creditLimit = parseFloat(customer.credit_limit) || 0;
  const pendingDebt = parseFloat(customer.pending_debt) || 0;

  return {
    customer,
    registration: {
      date: customer.date_time_registration,
      user_id: customer.user_id_registration,
      user_name: customer.registered_by_name,
      role: customer.registration_role
    },
    last_update: lastEntry
      ? { date: lastEntry.created_at, user_name: lastEntry.user_name, role: lastEntry.user_role, action: lastEntry.action }
      : null,
    credit: {
      payment_condition: customer.payment_condition,
      payment_behavior: customer.payment_behavior,
      credit_limit: creditLimit,
      credit_days: customer.credit_days,
      pending_debt: pendingDebt,
      overdue_debt: parseFloat(customer.overdue_debt) || 0,
      available_credit: customer.payment_behavior === 'RIESGO' ? 0 : Math.max(creditLimit - pendingDebt, 0),
      credit_blocked: customer.payment_behavior === 'RIESGO',
      usage_percent: creditLimit > 0 ? Math.round((pendingDebt / creditLimit) * 1000) / 10 : null,
      summary: ledger.summary,
      suggestion: ledger.suggestion,
      risk
    },
    orders: orderStats.rows[0],
    purchases,
    wallet: {
      balance: parseFloat(customer.ganagas_balance) || 0,
      ...wallet.rows[0]
    },
    loans: loans.rows[0]
  };
};

/**
 * Pedidos del cliente con estado de cobro del crédito.
 */
const getOrders = async (customerId, { status, date_from, date_to, ...pagination } = {}) => {
  const pg = paginate(pagination);
  const conditions = ['o.customer_id = $1', 'o.status = 1'];
  const params = [customerId];
  if (status) {
    params.push(status);
    conditions.push(`o.order_status = $${params.length}`);
  }
  if (date_from) {
    params.push(date_from);
    conditions.push(`${LIMA_DAY('o.order_datetime')} >= $${params.length}::date`);
  }
  if (date_to) {
    params.push(date_to);
    conditions.push(`${LIMA_DAY('o.order_datetime')} <= $${params.length}::date`);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;

  const [rows, totals] = await Promise.all([
    pool.query(`
      SELECT
        o.id, o.order_number, o.order_status, o.order_datetime, o.delivery_datetime,
        o.scheduled_at, o.total, o.discount, o.ganagas_balance_used, o.is_credit,
        COALESCE(o.actual_payment_method, o.payment_method::text) AS payment_method,
        o.delivery_address,
        u_del.full_name AS deliverer_name,
        (
          SELECT STRING_AGG(CONCAT(TRIM(TO_CHAR(od.quantity, 'FM999990.##')), ' x ', p.name), ', ' ORDER BY od.id)
          FROM order_details od
          JOIN products p ON p.id = od.product_id
          WHERE od.order_id = o.id AND od.status = 1
        ) AS items,
        cr.credit_amount,
        cr.credit_pending,
        to_char(cr.due_date, 'YYYY-MM-DD') AS credit_due_date
      FROM orders o
      LEFT JOIN users u_del ON u_del.id = o.deliverer_id
      LEFT JOIN LATERAL (
        SELECT
          SUM(x.amount) AS credit_amount,
          SUM(LEAST(x.amount, GREATEST(c.pending_debt - x.newer_charges, 0))) AS credit_pending,
          MIN(x.due_date) AS due_date
        FROM customers c
        JOIN LATERAL (
          SELECT
            t.amount,
            t.due_date,
            COALESCE((
              SELECT SUM(t2.amount) FROM customer_credit_transactions t2
              WHERE t2.customer_id = t.customer_id AND t2.transaction_type = 'CARGO'
                AND t2.status = 'active' AND t2.id > t.id
            ), 0) AS newer_charges
          FROM customer_credit_transactions t
          WHERE t.order_id = o.id AND t.transaction_type = 'CARGO' AND t.status = 'active'
        ) x ON true
        WHERE c.id = o.customer_id
      ) cr ON true
      ${where}
      ORDER BY o.order_datetime DESC, o.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, pg.limit, pg.offset]),
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COALESCE(SUM(o.total) FILTER (WHERE o.order_status = 'ENTREGADO'), 0) AS delivered_amount,
        COUNT(*) FILTER (WHERE o.order_status = 'ENTREGADO')::int AS delivered_count
      FROM orders o
      ${where}
    `, params)
  ]);

  return {
    data: rows.rows,
    totals: totals.rows[0],
    pagination: pageInfo(pg, totals.rows[0].total)
  };
};

/**
 * Billetera Ganagas: todos los movimientos con saldo anterior/posterior y origen.
 * @param {string} filters.type - 'earned' (ganados) | 'used' (utilizados)
 */
const getWallet = async (customerId, { type, bonus_type, date_from, date_to, ...pagination } = {}) => {
  const pg = paginate(pagination);
  const conditions = ['gm.customer_id = $1', 'gm.status = 1'];
  const params = [customerId];
  if (type === 'earned') conditions.push('gm.amount > 0');
  if (type === 'used') conditions.push('gm.amount < 0');
  if (bonus_type) {
    params.push(bonus_type);
    conditions.push(`gm.bonus_type = $${params.length}::enum_bonus_type`);
  }
  if (date_from) {
    params.push(date_from);
    conditions.push(`${LIMA_DAY('gm.date_time_register')} >= $${params.length}::date`);
  }
  if (date_to) {
    params.push(date_to);
    conditions.push(`${LIMA_DAY('gm.date_time_register')} <= $${params.length}::date`);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;

  const [rows, totals, balance] = await Promise.all([
    pool.query(`
      SELECT
        gm.id, gm.bonus_type, gm.amount, gm.previous_balance, gm.new_balance,
        gm.description, gm.date_time_register,
        gm.order_id, o.order_number,
        gm.related_customer_id, ru.full_name AS related_customer_name,
        u.full_name AS registered_by_name, r.code AS registered_by_role
      FROM ganagas_movements gm
      LEFT JOIN orders o ON o.id = gm.order_id
      LEFT JOIN customers rc ON rc.id = gm.related_customer_id
      LEFT JOIN users ru ON ru.id = rc.user_id
      LEFT JOIN users u ON u.id = gm.user_id_register
      LEFT JOIN roles r ON r.id = u.role_id
      ${where}
      ORDER BY gm.date_time_register DESC, gm.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, pg.limit, pg.offset]),
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COALESCE(SUM(gm.amount) FILTER (WHERE gm.amount > 0), 0) AS earned,
        COALESCE(-SUM(gm.amount) FILTER (WHERE gm.amount < 0), 0) AS used
      FROM ganagas_movements gm
      ${where}
    `, params),
    pool.query(`
      SELECT
        c.ganagas_balance AS balance,
        COALESCE((SELECT SUM(amount) FROM ganagas_movements WHERE customer_id = c.id AND status = 1 AND amount > 0), 0) AS total_earned,
        COALESCE((SELECT -SUM(amount) FROM ganagas_movements WHERE customer_id = c.id AND status = 1 AND amount < 0), 0) AS total_used
      FROM customers c
      WHERE c.id = $1
    `, [customerId])
  ]);

  return {
    summary: balance.rows[0],
    filtered: totals.rows[0],
    data: rows.rows,
    pagination: pageInfo(pg, totals.rows[0].total)
  };
};

/**
 * Préstamos de envases del cliente (vigentes y devueltos).
 */
const getLoans = async (customerId) => {
  const result = await pool.query(`
    SELECT
      cl.id, cl.container_type, cl.quantity, cl.quantity_returned,
      (cl.quantity - cl.quantity_returned) AS pending,
      cl.debt_type, cl.loan_date, cl.return_date, cl.status, cl.notes,
      cl.order_id, o.order_number,
      p.name AS product_name,
      w.name AS warehouse_name,
      u.full_name AS registered_by_name
    FROM customer_loans cl
    LEFT JOIN orders o ON o.id = cl.order_id
    LEFT JOIN products p ON p.id = cl.product_id
    LEFT JOIN warehouses w ON w.id = cl.warehouse_id
    LEFT JOIN users u ON u.id = cl.user_id_register
    WHERE cl.customer_id = $1
    ORDER BY cl.loan_date DESC, cl.id DESC
  `, [customerId]);
  return result.rows;
};

module.exports = {
  getProfile,
  getPurchaseInsight,
  getOrderContext,
  getOrders,
  getWallet,
  getLoans
};
