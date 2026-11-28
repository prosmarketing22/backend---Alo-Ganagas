// ============================================================
// LIBRO DE CRÉDITOS POR CLIENTE (FIFO)
//
// Cada CARGO (crédito generado por un pedido o ajuste) tiene su propia
// fecha de vencimiento (due_date = fecha del cargo + días de crédito del
// cliente en ese momento). Los ABONO se registran por cliente, así que se
// aplican a los cargos más antiguos primero (FIFO), igual que
// orderModel.CREDIT_STATUS_JOIN. Con eso se sabe, para cada crédito:
//   - cuánto se pagó y cuándo quedó cancelado,
//   - si se pagó puntual (en o antes del vencimiento) o con retraso,
//   - si sigue pendiente y cuántos días lleva vencido.
//
// Todas las fechas se comparan como días calendario de Lima (UTC-5).
// ============================================================

const {
  RISK_OVERDUE_DAYS
} = require('../utils/customerConstants');

const DAY_MS = 24 * 60 * 60 * 1000;
const LIMA_OFFSET_MS = -5 * 60 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, '0');

/** Día calendario de Lima ("YYYY-MM-DD") de un instante */
const toLimaDateStr = (value = new Date()) => {
  const date = value instanceof Date ? value : new Date(value);
  const lima = new Date(date.getTime() + LIMA_OFFSET_MS);
  return `${lima.getUTCFullYear()}-${pad2(lima.getUTCMonth() + 1)}-${pad2(lima.getUTCDate())}`;
};

/** Días entre dos fechas "YYYY-MM-DD" (to - from) */
const daysBetween = (fromStr, toStr) => {
  const [fy, fm, fd] = fromStr.split('-').map(Number);
  const [ty, tm, td] = toStr.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS);
};

const toCents = (value) => Math.round((parseFloat(value) || 0) * 100);
const fromCents = (cents) => Math.round(cents) / 100;

const average = (values) =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : 0;

/**
 * Construye el libro de un cliente.
 * @param {Array} transactions - Transacciones activas del cliente, cualquier orden.
 *   Campos usados: id, transaction_type, amount, date_time_registration,
 *   due_date ("YYYY-MM-DD"), credit_days, order_id, order_number, origin, description
 * @param {Object} options
 * @param {string} options.today - Día de referencia "YYYY-MM-DD" (default: hoy en Lima)
 */
const buildLedger = (transactions, { today = toLimaDateStr() } = {}) => {
  const sorted = [...transactions].sort((a, b) => a.id - b.id);
  const charges = [];
  const payments = [];
  const openCharges = [];

  sorted.forEach((tx) => {
    const amountCents = toCents(tx.amount);
    if (tx.transaction_type === 'CARGO') {
      const charge = {
        id: tx.id,
        order_id: tx.order_id || null,
        order_number: tx.order_number || null,
        origin: tx.origin,
        description: tx.description || null,
        date: tx.date_time_registration,
        charge_date: toLimaDateStr(tx.date_time_registration),
        due_date: tx.due_date || toLimaDateStr(tx.date_time_registration),
        credit_days: tx.credit_days ?? null,
        amountCents,
        paidCents: 0,
        paid_at: null,
        applied_payments: []
      };
      charges.push(charge);
      openCharges.push(charge);
      return;
    }

    // ABONO: cubre los cargos abiertos más antiguos
    let remaining = amountCents;
    const appliedTo = [];
    while (remaining > 0 && openCharges.length > 0) {
      const charge = openCharges[0];
      const take = Math.min(remaining, charge.amountCents - charge.paidCents);
      charge.paidCents += take;
      remaining -= take;
      charge.applied_payments.push({ transaction_id: tx.id, amount: fromCents(take), date: tx.date_time_registration });
      appliedTo.push({ charge_id: charge.id, order_number: charge.order_number, amount: fromCents(take) });
      if (charge.paidCents >= charge.amountCents) {
        charge.paid_at = tx.date_time_registration;
        openCharges.shift();
      }
    }
    payments.push({ ...tx, applied_to: appliedTo });
  });

  const result = charges.map((charge) => {
    const pendingCents = Math.max(charge.amountCents - charge.paidCents, 0);
    const base = {
      id: charge.id,
      order_id: charge.order_id,
      order_number: charge.order_number,
      origin: charge.origin,
      description: charge.description,
      date: charge.date,
      charge_date: charge.charge_date,
      due_date: charge.due_date,
      credit_days: charge.credit_days,
      amount: fromCents(charge.amountCents),
      paid_amount: fromCents(charge.paidCents),
      pending_amount: fromCents(pendingCents),
      applied_payments: charge.applied_payments
    };

    if (pendingCents === 0) {
      const paidDate = toLimaDateStr(charge.paid_at);
      const daysLate = Math.max(daysBetween(charge.due_date, paidDate), 0);
      return {
        ...base,
        status: 'PAGADO',
        paid_at: charge.paid_at,
        punctuality: daysLate > 0 ? 'CON_RETRASO' : 'PUNTUAL',
        days_late: daysLate,
        days_to_pay: Math.max(daysBetween(charge.charge_date, paidDate), 0),
        days_overdue: 0
      };
    }

    const daysOverdue = Math.max(daysBetween(charge.due_date, today), 0);
    return {
      ...base,
      status: charge.paidCents > 0 ? 'PARCIAL' : 'PENDIENTE',
      paid_at: null,
      punctuality: daysOverdue > 0 ? 'VENCIDO' : 'POR_VENCER',
      days_late: null,
      days_to_pay: null,
      days_overdue: daysOverdue,
      days_to_due: Math.max(daysBetween(today, charge.due_date), 0)
    };
  });

  return { charges: result, payments, summary: summarizeCharges(result) };
};

/**
 * Indicadores de puntualidad de un conjunto de créditos ya evaluados.
 */
const summarizeCharges = (charges) => {
  const paid = charges.filter((c) => c.status === 'PAGADO');
  const onTime = paid.filter((c) => c.punctuality === 'PUNTUAL');
  const late = paid.filter((c) => c.punctuality === 'CON_RETRASO');
  const open = charges.filter((c) => c.status !== 'PAGADO');
  const overdue = open.filter((c) => c.punctuality === 'VENCIDO');
  const notDue = open.filter((c) => c.punctuality === 'POR_VENCER');
  const sum = (list, key) => fromCents(list.reduce((acc, c) => acc + toCents(c[key]), 0));
  const nextDue = notDue.map((c) => c.due_date).sort()[0] || null;

  return {
    credits_count: charges.length,
    total_charged: sum(charges, 'amount'),
    total_paid: sum(charges, 'paid_amount'),
    pending_amount: sum(open, 'pending_amount'),
    overdue_amount: sum(overdue, 'pending_amount'),
    not_due_amount: sum(notDue, 'pending_amount'),
    paid_count: paid.length,
    paid_on_time_count: onTime.length,
    paid_late_count: late.length,
    open_count: open.length,
    overdue_count: overdue.length,
    on_time_rate: paid.length ? Math.round((onTime.length / paid.length) * 1000) / 10 : null,
    avg_days_late: average(late.map((c) => c.days_late)),
    avg_days_to_pay: average(paid.map((c) => c.days_to_pay)),
    max_days_late: late.reduce((max, c) => Math.max(max, c.days_late), 0),
    max_days_overdue: overdue.reduce((max, c) => Math.max(max, c.days_overdue), 0),
    next_due_date: nextDue
  };
};

/**
 * Calificación sugerida a partir del historial real (referencial; la
 * calificación oficial la define Gerencia):
 *   - RIESGO:  mantiene deuda vencida hace más de RISK_OVERDUE_DAYS días.
 *   - DEMORA:  tiene deuda vencida, o al menos 1 de cada 3 créditos pagados fue con retraso.
 *   - PUNTUAL: cumple sus pagos en la fecha acordada (o aún no tiene historial).
 */
const suggestPaymentBehavior = (summary) => {
  if (!summary) return { behavior: 'PUNTUAL', reason: 'Sin historial de créditos' };

  if (summary.overdue_amount > 0 && summary.max_days_overdue > RISK_OVERDUE_DAYS) {
    return {
      behavior: 'RIESGO',
      reason: `Deuda vencida de S/ ${summary.overdue_amount.toFixed(2)} con ${summary.max_days_overdue} días de atraso`
    };
  }
  if (summary.overdue_amount > 0) {
    return {
      behavior: 'DEMORA',
      reason: `Deuda vencida de S/ ${summary.overdue_amount.toFixed(2)} (${summary.max_days_overdue} días de atraso)`
    };
  }
  if (summary.paid_count > 0 && summary.paid_late_count / summary.paid_count >= 1 / 3) {
    return {
      behavior: 'DEMORA',
      reason: `${summary.paid_late_count} de ${summary.paid_count} créditos pagados con retraso (${summary.avg_days_late} días en promedio)`
    };
  }
  if (summary.paid_count > 0) {
    return {
      behavior: 'PUNTUAL',
      reason: `${summary.paid_on_time_count} de ${summary.paid_count} créditos pagados a tiempo`
    };
  }
  return { behavior: 'PUNTUAL', reason: 'Sin créditos pagados todavía' };
};

module.exports = {
  buildLedger,
  summarizeCharges,
  suggestPaymentBehavior,
  toLimaDateStr,
  daysBetween
};
