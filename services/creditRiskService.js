const pool = require('../config/db');
const creditRiskModel = require('../models/creditRiskModel');
const customerCreditModel = require('../models/customerCreditModel');
const customerHistoryModel = require('../models/customerHistoryModel');
const { buildLedger, suggestPaymentBehavior, toLimaDateStr, daysBetween } = require('./creditLedgerService');
const { PAYMENT_BEHAVIOR_LABELS } = require('../utils/customerConstants');

// ============================================================
// MOTOR DE RIESGO DE COBRANZA
// Evalúa a cada cliente con su libro de créditos (FIFO, mismo cálculo que
// la vista 360 y los reportes) contra las reglas de credit_risk_settings.
// Se ejecuta: cada hora (scheduler), al guardar las reglas, y para un
// cliente puntual después de registrar un pago o una entrega.
// Todo cambio queda en el historial del cliente (origen SISTEMA).
// ============================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const money = (value) => `S/ ${(Math.round((Number(value) || 0) * 100) / 100).toFixed(2)}`;

const addDays = (dateStr, days) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return next.toISOString().slice(0, 10);
};

const plural = (n, singular, pluralForm) => `${n} ${n === 1 ? singular : pluralForm}`;

/**
 * Regla(s) de marcado que cumple un cliente que hoy NO está en riesgo.
 * @returns {{ rule: string, reason: string } | null}
 */
const findFlagReason = ({ customer, charges }, settings, today) => {
  if (!settings.auto_flag_enabled) return null;

  // Periodo de gracia tras quitar el riesgo manualmente
  const clearedDay = customer.risk_cleared_at ? toLimaDateStr(customer.risk_cleared_at) : null;
  if (clearedDay && customer.risk_cleared_source === 'MANUAL' &&
      daysBetween(clearedDay, today) < settings.manual_grace_days) {
    return null;
  }

  if (settings.overdue_rule_enabled) {
    const overdue = charges.filter((c) => c.status !== 'PAGADO' && c.days_overdue >= settings.overdue_days);
    const amount = overdue.reduce((sum, c) => sum + c.pending_amount, 0);
    if (overdue.length > 0 && amount >= settings.overdue_min_amount) {
      const maxDays = Math.max(...overdue.map((c) => c.days_overdue));
      return {
        rule: 'OVERDUE',
        reason: `Deuda vencida de ${money(amount)} con ${maxDays} días de atraso (regla: ${settings.overdue_days} días o más)`
      };
    }
  }

  if (settings.late_rule_enabled) {
    // Solo cuenta el historial posterior a la última vez que se le quitó el riesgo
    let windowStart = settings.late_window_days > 0 ? addDays(today, -settings.late_window_days) : null;
    if (clearedDay && (!windowStart || clearedDay > windowStart)) windowStart = clearedDay;

    const late = charges.filter((c) => {
      if (windowStart && c.charge_date < windowStart) return false;
      if (c.status === 'PAGADO') return c.days_late >= settings.late_min_days;
      return c.days_overdue >= settings.late_min_days;
    });
    if (late.length >= settings.late_count) {
      const period = settings.late_window_days > 0 ? `en los últimos ${settings.late_window_days} días` : 'en su historial';
      return {
        rule: 'LATE',
        reason: `${plural(late.length, 'crédito pagado o vencido', 'créditos pagados o vencidos')} con ${settings.late_min_days}+ días de atraso ${period}`
      };
    }
  }

  return null;
};

/**
 * Estado de las condiciones para quitar el riesgo (solo si lo marcó el sistema).
 */
const getClearProgress = ({ customer, summary, paidOrders }, settings, today) => {
  const daysInRisk = customer.risk_since ? daysBetween(toLimaDateStr(customer.risk_since), today) : 0;
  const conditions = [
    {
      key: 'no_overdue',
      label: 'Sin deuda vencida',
      met: summary.overdue_amount <= 0,
      detail: summary.overdue_amount > 0 ? `Debe ${money(summary.overdue_amount)} vencido` : 'Al día'
    }
  ];
  if (settings.clear_paid_orders > 0) {
    conditions.push({
      key: 'paid_orders',
      label: `${plural(settings.clear_paid_orders, 'pedido pagado', 'pedidos pagados')} en la entrega`,
      met: paidOrders >= settings.clear_paid_orders,
      detail: `${paidOrders} de ${settings.clear_paid_orders}`
    });
  }
  if (settings.clear_min_days > 0) {
    conditions.push({
      key: 'min_days',
      label: `${settings.clear_min_days} días en observación`,
      met: daysInRisk >= settings.clear_min_days,
      detail: `${daysInRisk} de ${settings.clear_min_days} días`
    });
  }

  const automatic = customer.risk_source === 'AUTO' && settings.auto_clear_enabled;
  return {
    automatic,
    days_in_risk: daysInRisk,
    paid_orders: paidOrders,
    conditions,
    ready: automatic && conditions.every((c) => c.met)
  };
};

/**
 * Evaluación pura de un cliente.
 * @returns {{ action: 'FLAG'|'CLEAR'|null, reason?: string, rule?: string, next_behavior?: string, progress?: Object }}
 */
const evaluateCustomer = (state, settings, today = toLimaDateStr()) => {
  if (state.customer.payment_behavior !== 'RIESGO') {
    const flag = findFlagReason(state, settings, today);
    return flag ? { action: 'FLAG', ...flag } : { action: null };
  }

  const progress = getClearProgress(state, settings, today);
  if (!progress.ready) return { action: null, progress };

  const suggestion = suggestPaymentBehavior(state.summary);
  const nextBehavior = suggestion.behavior === 'RIESGO' ? 'DEMORA' : suggestion.behavior;
  return {
    action: 'CLEAR',
    progress,
    next_behavior: nextBehavior,
    reason: `Cumplió las condiciones para salir de riesgo (${progress.conditions.map((c) => c.label.toLowerCase()).join(', ')})`
  };
};

/**
 * Carga el estado (cliente + libro + pedidos pagados desde que fue marcado).
 * @param {number[]|null} customerIds - null = todos los clientes con historial de crédito o en riesgo
 */
const loadStates = async (customerIds = null) => {
  const params = [];
  let filter = `(c.payment_behavior = 'RIESGO' OR EXISTS (
      SELECT 1 FROM customer_credit_transactions t WHERE t.customer_id = c.id AND t.status = 'active'))`;
  if (customerIds) {
    params.push(customerIds);
    filter = `c.id = ANY($1::int[])`;
  }

  const customers = await pool.query(`
    SELECT c.id, u.full_name, u.phone, c.address, c.district, c.payment_behavior,
      c.risk_source, c.risk_since, c.risk_reason, c.risk_cleared_at, c.risk_cleared_source,
      c.credit_limit, c.pending_debt
    FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE c.status != 'deleted' AND ${filter}
  `, params);
  if (customers.rows.length === 0) return [];

  const ids = customers.rows.map((c) => c.id);
  const [transactions, paidOrders] = await Promise.all([
    customerIds && customerIds.length === 1
      ? customerCreditModel.getLedgerTransactions(customerIds[0])
      : customerCreditModel.getLedgerTransactions(null),
    // Pedidos entregados SIN cargo a crédito desde que el cliente fue marcado
    pool.query(`
      SELECT o.customer_id, COUNT(*)::int AS paid_orders
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      WHERE c.id = ANY($1::int[])
        AND c.payment_behavior = 'RIESGO'
        AND o.status = 1 AND o.order_status = 'ENTREGADO'
        AND o.delivery_datetime >= c.risk_since
        AND NOT EXISTS (
          SELECT 1 FROM customer_credit_transactions t
          WHERE t.order_id = o.id AND t.transaction_type = 'CARGO' AND t.status = 'active'
        )
      GROUP BY o.customer_id
    `, [ids])
  ]);

  const txByCustomer = new Map();
  transactions.forEach((tx) => {
    if (!txByCustomer.has(tx.customer_id)) txByCustomer.set(tx.customer_id, []);
    txByCustomer.get(tx.customer_id).push(tx);
  });
  const paidByCustomer = new Map(paidOrders.rows.map((r) => [r.customer_id, r.paid_orders]));
  const today = toLimaDateStr();

  return customers.rows.map((customer) => {
    const ledger = buildLedger(txByCustomer.get(customer.id) || [], { today });
    return {
      customer,
      charges: ledger.charges,
      summary: ledger.summary,
      paidOrders: paidByCustomer.get(customer.id) || 0
    };
  });
};

const customerBrief = (state) => ({
  id: state.customer.id,
  full_name: state.customer.full_name,
  phone: state.customer.phone,
  address: state.customer.address,
  district: state.customer.district,
  payment_behavior: state.customer.payment_behavior,
  pending_debt: Number(state.customer.pending_debt) || 0,
  overdue_amount: state.summary.overdue_amount,
  max_days_overdue: state.summary.max_days_overdue
});

const flagCustomer = async (state, evaluation) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE customers
       SET payment_behavior = 'RIESGO', risk_source = 'AUTO', risk_reason = $2, date_time_modification = NOW()
       WHERE id = $1 AND payment_behavior <> 'RIESGO'
       RETURNING id`,
      [state.customer.id, evaluation.reason.slice(0, 255)]
    );
    if (updated.rowCount > 0) {
      await customerHistoryModel.log(client, {
        customerId: state.customer.id,
        action: customerHistoryModel.ACTIONS.COMPORTAMIENTO_PAGO,
        changes: [{
          field: 'payment_behavior',
          label: 'Comportamiento de pago',
          from: PAYMENT_BEHAVIOR_LABELS[state.customer.payment_behavior] || state.customer.payment_behavior,
          to: PAYMENT_BEHAVIOR_LABELS.RIESGO
        }],
        source: customerHistoryModel.SOURCES.SISTEMA,
        notes: `Marcado automáticamente: ${evaluation.reason}`
      });
    }
    await client.query('COMMIT');
    return updated.rowCount > 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const clearCustomerAutomatically = async (state, evaluation) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE customers
       SET payment_behavior = $2, risk_source = NULL, date_time_modification = NOW()
       WHERE id = $1 AND payment_behavior = 'RIESGO' AND risk_source = 'AUTO'
       RETURNING id`,
      [state.customer.id, evaluation.next_behavior]
    );
    if (updated.rowCount > 0) {
      await customerHistoryModel.log(client, {
        customerId: state.customer.id,
        action: customerHistoryModel.ACTIONS.COMPORTAMIENTO_PAGO,
        changes: [{
          field: 'payment_behavior',
          label: 'Comportamiento de pago',
          from: PAYMENT_BEHAVIOR_LABELS.RIESGO,
          to: PAYMENT_BEHAVIOR_LABELS[evaluation.next_behavior]
        }],
        source: customerHistoryModel.SOURCES.SISTEMA,
        notes: `Riesgo quitado automáticamente: ${evaluation.reason}`.slice(0, 255)
      });
    }
    await client.query('COMMIT');
    return updated.rowCount > 0;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Evalúa (y opcionalmente aplica) las reglas.
 * @param {Object} options
 * @param {boolean} options.apply - false = solo simular (vista previa)
 * @param {Object} options.settings - reglas a usar (default: las guardadas)
 * @param {number[]} options.customerIds - limitar a ciertos clientes
 */
const run = async ({ apply = true, settings = null, customerIds = null } = {}) => {
  const rules = settings || await creditRiskModel.getSettings();
  const states = await loadStates(customerIds);
  const today = toLimaDateStr();
  const flagged = [];
  const cleared = [];

  for (const state of states) {
    const evaluation = evaluateCustomer(state, rules, today);
    if (evaluation.action === 'FLAG') {
      const done = apply ? await flagCustomer(state, evaluation) : true;
      if (done) flagged.push({ ...customerBrief(state), reason: evaluation.reason, rule: evaluation.rule });
    } else if (evaluation.action === 'CLEAR') {
      const done = apply ? await clearCustomerAutomatically(state, evaluation) : true;
      if (done) cleared.push({ ...customerBrief(state), reason: evaluation.reason, next_behavior: evaluation.next_behavior });
    }
  }

  if (apply && !customerIds) await creditRiskModel.touchLastRun();
  return { evaluated: states.length, flagged, cleared };
};

/**
 * Reevaluación de un cliente tras un pago o una entrega. Nunca lanza:
 * un fallo aquí no debe afectar la operación que ya se registró.
 */
const reevaluateCustomer = async (customerId) => {
  if (!customerId) return null;
  try {
    return await run({ customerIds: [Number(customerId)] });
  } catch (error) {
    console.error(`[CreditRisk] Error reevaluando cliente ${customerId}:`, error.message);
    return null;
  }
};

/**
 * Clientes actualmente en riesgo con el detalle de cómo salir de él.
 */
const getRiskCustomers = async () => {
  const settings = await creditRiskModel.getSettings();
  const ids = await pool.query(`SELECT id FROM customers WHERE payment_behavior = 'RIESGO' AND status != 'deleted'`);
  if (ids.rows.length === 0) return { settings, customers: [] };

  const states = await loadStates(ids.rows.map((r) => r.id));
  const today = toLimaDateStr();
  const customers = states
    .map((state) => ({
      ...customerBrief(state),
      credit_limit: Number(state.customer.credit_limit) || 0,
      risk_source: state.customer.risk_source,
      risk_since: state.customer.risk_since,
      risk_reason: state.customer.risk_reason,
      progress: getClearProgress(state, settings, today)
    }))
    .sort((a, b) => new Date(b.risk_since || 0) - new Date(a.risk_since || 0));

  return { settings, customers };
};

/**
 * Detalle de riesgo de un cliente (vista 360 / pedidos).
 */
const getCustomerRisk = async (customerId) => {
  const [settings, states] = await Promise.all([
    creditRiskModel.getSettings(),
    loadStates([Number(customerId)])
  ]);
  const state = states[0];
  if (!state) return null;
  const isRisk = state.customer.payment_behavior === 'RIESGO';
  return {
    is_risk: isRisk,
    risk_source: state.customer.risk_source,
    risk_since: state.customer.risk_since,
    risk_reason: state.customer.risk_reason,
    progress: isRisk ? getClearProgress(state, settings, toLimaDateStr()) : null
  };
};

/**
 * Quitar el riesgo manualmente (solo Gerencia). Queda con la calificación que
 * sugiere su historial (puntual o con demora) y con periodo de gracia.
 */
const clearManually = async (customerId, actor, notes) => {
  const states = await loadStates([Number(customerId)]);
  const state = states[0];
  if (!state) {
    const error = new Error('Cliente no encontrado');
    error.status = 404;
    throw error;
  }
  if (state.customer.payment_behavior !== 'RIESGO') {
    const error = new Error('El cliente no está en riesgo de cobranza');
    error.status = 400;
    throw error;
  }

  const suggestion = suggestPaymentBehavior(state.summary);
  const nextBehavior = suggestion.behavior === 'RIESGO' ? 'DEMORA' : suggestion.behavior;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await customerCreditModel.applyPaymentBehavior(client, {
      customerId: state.customer.id,
      behavior: nextBehavior,
      actor,
      source: customerHistoryModel.SOURCES.CREDITOS,
      notes: `Riesgo de cobranza quitado manualmente${notes ? `: ${notes}` : ''}`
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return { customer_id: state.customer.id, payment_behavior: nextBehavior };
};

module.exports = {
  evaluateCustomer,
  run,
  reevaluateCustomer,
  getRiskCustomers,
  getCustomerRisk,
  clearManually
};
