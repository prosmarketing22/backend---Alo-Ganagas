const pool = require('../config/db');
const inventoryService = require('../services/inventoryService');
const inventoryModel = require('./inventoryModel');
const {
  DOCUMENT_TYPES,
  PAYMENT_CONDITIONS,
  SUPPLIER_PAYMENT_METHODS,
  PAYMENT_STATUSES,
  CONTAINER_TYPES,
  MAX_CREDIT_DAYS,
  MIXED_BATCH_PREFIX,
  SUPPLIER_BATCH_PREFIX,
  getDocumentLabel
} = require('../utils/purchaseConstants');
const { MIXED_METHOD, parseMixedPaymentDetails } = require('../utils/mixedPayment');
const { voucherForMethod } = require('../utils/purchaseVouchers');

/**
 * COMPRAS A PROVEEDORES Y CUENTAS POR PAGAR
 *
 * Una compra registra en UNA sola transacción:
 *  1. La cabecera (purchases) y su detalle (purchase_items).
 *  2. Un movimiento ENTRADA por producto en inventory_movements (purchase_id), con el mismo
 *     servicio de stock que usa el resto del sistema (stock por almacén, stock global y vacíos).
 *  3. El intercambio de envases con el proveedor (supplier_loans → "Préstamos Proveedores").
 *  4. El pago al contado o el adelanto de una compra a crédito (purchase_payments), con uno o
 *     varios métodos: el pago mixto se guarda como una fila por método con el mismo código PM-….
 *     Cada pago puede llevar su comprobante (voucher_path: Yape, Plin, transferencia…).
 *
 * Lo pagado, el saldo y el estado (Pendiente / Parcial / Pagado / Vencido) se calculan siempre
 * desde purchase_payments: no hay totales duplicados que se puedan desincronizar.
 */

const LIMA_TODAY_SQL = `(NOW() AT TIME ZONE 'America/Lima')::date`;
const MONEY_EPSILON = 0.005;

class PurchaseError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const isEnvaseType = (productType) => CONTAINER_TYPES.includes(productType);
const isValidDateStr = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
const cleanText = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return max ? text.slice(0, max) : text;
};
const hasMaxTwoDecimals = (value) => Math.abs(round2(value) - Number(value)) < 1e-9;

const getLimaToday = async (client = pool) => {
  const { rows } = await client.query(`SELECT to_char(${LIMA_TODAY_SQL}, 'YYYY-MM-DD') AS today`);
  return rows[0].today;
};

const toMoney = (value) => round2(Number(value) || 0);

// ------------------------------------------------------------------
// Consulta base (compra + proveedor + pagos calculados)
// ------------------------------------------------------------------

const BASE_SELECT = `
  SELECT
    pu.id,
    pu.purchase_number,
    pu.supplier_id,
    pu.warehouse_id,
    to_char(pu.purchase_date, 'YYYY-MM-DD') AS purchase_date,
    pu.document_type,
    pu.document_number,
    pu.payment_condition,
    pu.credit_days,
    to_char(pu.due_date, 'YYYY-MM-DD') AS due_date,
    pu.total,
    pu.notes,
    pu.status,
    pu.cancel_reason,
    pu.cancelled_at,
    cancel_user.full_name AS cancelled_by_name,
    pu.user_id_registration,
    pu.date_time_registration,
    reg_user.full_name AS registered_by_name,
    s.business_name AS supplier_name,
    s.trade_name AS supplier_trade_name,
    s.ruc AS supplier_ruc,
    s.phone AS supplier_phone,
    w.name AS warehouse_name,
    pay.amount_paid,
    pay.payments_count,
    to_char(pay.last_payment_date, 'YYYY-MM-DD') AS last_payment_date,
    pay.last_payment_method,
    pay.payment_methods,
    CASE WHEN pu.status = 'ANULADA' THEN 0
         ELSE GREATEST(pu.total - pay.amount_paid, 0) END::numeric(12, 2) AS balance,
    (pu.status = 'ACTIVA' AND pu.total - pay.amount_paid > 0
      AND pu.due_date IS NOT NULL AND pu.due_date < ${LIMA_TODAY_SQL}) AS is_overdue,
    CASE WHEN pu.due_date IS NULL THEN NULL ELSE (pu.due_date - ${LIMA_TODAY_SQL}) END AS days_to_due,
    CASE
      WHEN pu.status = 'ANULADA' THEN 'ANULADA'
      WHEN pu.total - pay.amount_paid <= 0 THEN 'PAGADO'
      WHEN pu.due_date IS NOT NULL AND pu.due_date < ${LIMA_TODAY_SQL} THEN 'VENCIDO'
      WHEN pay.amount_paid > 0 THEN 'PARCIAL'
      ELSE 'PENDIENTE'
    END AS payment_status
  FROM purchases pu
  JOIN suppliers s ON s.id = pu.supplier_id
  JOIN warehouses w ON w.id = pu.warehouse_id
  LEFT JOIN users reg_user ON reg_user.id = pu.user_id_registration
  LEFT JOIN users cancel_user ON cancel_user.id = pu.cancelled_by
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(SUM(pp.amount), 0)::numeric(12, 2) AS amount_paid,
      COUNT(pp.id)::int AS payments_count,
      MAX(pp.payment_date) AS last_payment_date,
      (ARRAY_AGG(pp.payment_method ORDER BY pp.payment_date DESC, pp.id DESC))[1] AS last_payment_method,
      COALESCE(ARRAY_AGG(DISTINCT pp.payment_method) FILTER (WHERE pp.id IS NOT NULL), '{}') AS payment_methods
    FROM purchase_payments pp
    WHERE pp.purchase_id = pu.id AND pp.status = 'active'
  ) pay ON TRUE
`;

/**
 * Filtros compartidos por el historial y sus totales.
 * Devuelve la CTE "base" (filtros sobre columnas propias) y el filtro de estado de pago (derivado).
 */
const buildPurchaseFilters = (filters = {}) => {
  const params = [];
  const where = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.supplier_id) where.push(`pu.supplier_id = ${add(parseInt(filters.supplier_id, 10))}`);
  if (filters.warehouse_id) where.push(`pu.warehouse_id = ${add(parseInt(filters.warehouse_id, 10))}`);
  if (filters.start_date && isValidDateStr(filters.start_date)) {
    where.push(`pu.purchase_date >= ${add(filters.start_date)}::date`);
  }
  if (filters.end_date && isValidDateStr(filters.end_date)) {
    where.push(`pu.purchase_date <= ${add(filters.end_date)}::date`);
  }
  if (filters.payment_condition && PAYMENT_CONDITIONS.includes(filters.payment_condition)) {
    where.push(`pu.payment_condition = ${add(filters.payment_condition)}`);
  }
  if (filters.product_id) {
    where.push(`EXISTS (SELECT 1 FROM purchase_items fpi WHERE fpi.purchase_id = pu.id AND fpi.product_id = ${add(parseInt(filters.product_id, 10))})`);
  }
  if (filters.search) {
    const term = add(`%${String(filters.search).trim()}%`);
    where.push(`(pu.purchase_number ILIKE ${term} OR pu.document_number ILIKE ${term} OR s.business_name ILIKE ${term} OR s.trade_name ILIKE ${term})`);
  }

  let statusWhere = '';
  if (filters.payment_status === 'POR_PAGAR') {
    statusWhere = `WHERE status = 'ACTIVA' AND balance > 0`;
  } else if (PAYMENT_STATUSES.includes(filters.payment_status)) {
    statusWhere = `WHERE payment_status = ${add(filters.payment_status)}`;
  }

  const cte = `WITH base AS (${BASE_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''})`;
  return { cte, statusWhere, params };
};

const ITEMS_SELECT = `
  SELECT
    pi.id,
    pi.purchase_id,
    pi.product_id,
    pi.quantity,
    pi.empties_given,
    pi.unit_cost,
    pi.subtotal,
    pi.previous_cost,
    pi.cost_updated,
    pi.inventory_movement_id,
    pi.reversal_movement_id,
    p.code AS product_code,
    p.name AS product_name,
    p.product_type,
    mu.abbreviation AS unit_abbreviation,
    mu.allows_decimals AS unit_allows_decimals,
    im.previous_stock,
    im.new_stock,
    im.date_time_register AS movement_date,
    rim.date_time_register AS reversal_date
  FROM purchase_items pi
  JOIN products p ON p.id = pi.product_id
  LEFT JOIN measurement_units mu ON mu.id = p.unit_id
  LEFT JOIN inventory_movements im ON im.id = pi.inventory_movement_id
  LEFT JOIN inventory_movements rim ON rim.id = pi.reversal_movement_id
`;

const getItemsByPurchaseIds = async (ids, client = pool) => {
  if (!ids.length) return {};
  const { rows } = await client.query(
    `${ITEMS_SELECT} WHERE pi.purchase_id = ANY($1::int[]) ORDER BY pi.purchase_id, pi.id`,
    [ids]
  );
  return rows.reduce((acc, row) => {
    (acc[row.purchase_id] = acc[row.purchase_id] || []).push(row);
    return acc;
  }, {});
};

// ------------------------------------------------------------------
// Consultas
// ------------------------------------------------------------------

const getAll = async (filters = {}) => {
  const page = Math.max(parseInt(filters.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 10, 1), 200);
  const { cte, statusWhere, params } = buildPurchaseFilters(filters);

  const countResult = await pool.query(`${cte} SELECT COUNT(*)::int AS total FROM base ${statusWhere}`, params);
  const total = countResult.rows[0].total;

  const listParams = [...params, limit, (page - 1) * limit];
  const { rows } = await pool.query(
    `${cte} SELECT * FROM base ${statusWhere}
     ORDER BY purchase_date DESC, id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  const itemsByPurchase = await getItemsByPurchaseIds(rows.map(r => r.id));
  const data = rows.map(row => ({ ...row, items: itemsByPurchase[row.id] || [] }));

  return {
    data,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
};

/**
 * Totales del historial con los mismos filtros (las compras anuladas no suman dinero).
 */
const getStats = async (filters = {}) => {
  const { cte, statusWhere, params } = buildPurchaseFilters(filters);
  const { rows } = await pool.query(`
    ${cte},
    filtered AS (SELECT * FROM base ${statusWhere})
    SELECT
      COUNT(*) FILTER (WHERE status = 'ACTIVA')::int AS purchases_count,
      COUNT(*) FILTER (WHERE status = 'ANULADA')::int AS annulled_count,
      COUNT(*) FILTER (WHERE status = 'ACTIVA' AND payment_condition = 'CONTADO')::int AS cash_count,
      COUNT(*) FILTER (WHERE status = 'ACTIVA' AND payment_condition = 'CREDITO')::int AS credit_count,
      COALESCE(SUM(total) FILTER (WHERE status = 'ACTIVA'), 0)::numeric(12, 2) AS total_amount,
      COALESCE(SUM(amount_paid) FILTER (WHERE status = 'ACTIVA'), 0)::numeric(12, 2) AS paid_amount,
      COALESCE(SUM(balance) FILTER (WHERE status = 'ACTIVA'), 0)::numeric(12, 2) AS balance_amount,
      COALESCE(SUM(balance) FILTER (WHERE is_overdue), 0)::numeric(12, 2) AS overdue_amount,
      COUNT(*) FILTER (WHERE is_overdue)::int AS overdue_count,
      COALESCE((
        SELECT SUM(pi.quantity) FROM purchase_items pi JOIN products p ON p.id = pi.product_id
        WHERE pi.purchase_id IN (SELECT id FROM filtered WHERE status = 'ACTIVA')
          AND p.product_type IN ('BALON_GAS', 'BIDON_AGUA')
      ), 0)::int AS full_units,
      COALESCE((
        SELECT SUM(pi.empties_given) FROM purchase_items pi
        WHERE pi.purchase_id IN (SELECT id FROM filtered WHERE status = 'ACTIVA')
      ), 0)::int AS empties_given
    FROM filtered
  `, params);
  return rows[0];
};

const getById = async (id, client = pool) => {
  const { rows } = await client.query(`${BASE_SELECT} WHERE pu.id = $1`, [id]);
  const purchase = rows[0];
  if (!purchase) return null;

  const itemsByPurchase = await getItemsByPurchaseIds([purchase.id], client);
  const payments = await client.query(`
    SELECT
      pp.id, pp.purchase_id, to_char(pp.payment_date, 'YYYY-MM-DD') AS payment_date,
      pp.amount, pp.payment_method, pp.operation_number, pp.notes, pp.batch_code, pp.is_initial,
      pp.voucher_path,
      pp.status, pp.annul_reason, pp.annulled_at, annul_user.full_name AS annulled_by_name,
      pp.date_time_registration, reg_user.full_name AS registered_by_name
    FROM purchase_payments pp
    LEFT JOIN users reg_user ON reg_user.id = pp.user_id_registration
    LEFT JOIN users annul_user ON annul_user.id = pp.annulled_by
    WHERE pp.purchase_id = $1
    ORDER BY pp.payment_date, pp.id
  `, [id]);

  return {
    ...purchase,
    items: itemsByPurchase[purchase.id] || [],
    payments: payments.rows
  };
};

/**
 * Cuentas por pagar: deuda por proveedor + compras pendientes + indicadores.
 */
const getPayables = async (filters = {}) => {
  const params = [];
  let supplierWhere = '';
  if (filters.supplier_id) {
    params.push(parseInt(filters.supplier_id, 10));
    supplierWhere = `AND pu.supplier_id = $${params.length}`;
  }

  const { rows: pending } = await pool.query(`
    WITH base AS (${BASE_SELECT} WHERE pu.status = 'ACTIVA' ${supplierWhere})
    SELECT * FROM base
    WHERE balance > 0
    ORDER BY COALESCE(due_date, purchase_date), purchase_date, id
  `, params);

  const itemsByPurchase = await getItemsByPurchaseIds(pending.map(r => r.id));

  const suppliersMap = new Map();
  pending.forEach((purchase) => {
    const balance = toMoney(purchase.balance);
    let entry = suppliersMap.get(purchase.supplier_id);
    if (!entry) {
      entry = {
        supplier_id: purchase.supplier_id,
        supplier_name: purchase.supplier_name,
        supplier_trade_name: purchase.supplier_trade_name,
        supplier_ruc: purchase.supplier_ruc,
        supplier_phone: purchase.supplier_phone,
        pending_count: 0,
        overdue_count: 0,
        balance: 0,
        overdue_amount: 0,
        due_soon_amount: 0,
        next_due_date: null,
        oldest_overdue_days: 0,
        purchases: []
      };
      suppliersMap.set(purchase.supplier_id, entry);
    }
    entry.pending_count += 1;
    entry.balance = round2(entry.balance + balance);
    if (purchase.is_overdue) {
      entry.overdue_count += 1;
      entry.overdue_amount = round2(entry.overdue_amount + balance);
      entry.oldest_overdue_days = Math.max(entry.oldest_overdue_days, -Number(purchase.days_to_due || 0));
    } else if (purchase.days_to_due !== null && Number(purchase.days_to_due) <= 7) {
      entry.due_soon_amount = round2(entry.due_soon_amount + balance);
    }
    if (purchase.due_date && !purchase.is_overdue && (!entry.next_due_date || purchase.due_date < entry.next_due_date)) {
      entry.next_due_date = purchase.due_date;
    }
    entry.purchases.push({ ...purchase, items: itemsByPurchase[purchase.id] || [] });
  });

  const suppliers = [...suppliersMap.values()].sort((a, b) =>
    (b.overdue_amount - a.overdue_amount) || (b.balance - a.balance));

  const paidThisMonth = await pool.query(`
    SELECT COALESCE(SUM(pp.amount), 0)::numeric(12, 2) AS amount, COUNT(*)::int AS count
    FROM purchase_payments pp
    JOIN purchases pu ON pu.id = pp.purchase_id
    WHERE pp.status = 'active'
      AND date_trunc('month', pp.payment_date) = date_trunc('month', ${LIMA_TODAY_SQL})
      ${supplierWhere}
  `, params);

  const summary = suppliers.reduce((acc, s) => ({
    total_balance: round2(acc.total_balance + s.balance),
    overdue_amount: round2(acc.overdue_amount + s.overdue_amount),
    due_soon_amount: round2(acc.due_soon_amount + s.due_soon_amount),
    pending_count: acc.pending_count + s.pending_count,
    overdue_count: acc.overdue_count + s.overdue_count
  }), { total_balance: 0, overdue_amount: 0, due_soon_amount: 0, pending_count: 0, overdue_count: 0 });

  return {
    summary: {
      ...summary,
      suppliers_count: suppliers.length,
      paid_this_month: toMoney(paidThisMonth.rows[0].amount),
      paid_this_month_count: paidThisMonth.rows[0].count
    },
    suppliers
  };
};

/**
 * Historial de pagos a proveedores.
 */
const getPayments = async (filters = {}) => {
  const page = Math.max(parseInt(filters.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 10, 1), 200);
  const params = [];
  const where = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.supplier_id) where.push(`pu.supplier_id = ${add(parseInt(filters.supplier_id, 10))}`);
  if (filters.purchase_id) where.push(`pp.purchase_id = ${add(parseInt(filters.purchase_id, 10))}`);
  if (filters.start_date && isValidDateStr(filters.start_date)) where.push(`pp.payment_date >= ${add(filters.start_date)}::date`);
  if (filters.end_date && isValidDateStr(filters.end_date)) where.push(`pp.payment_date <= ${add(filters.end_date)}::date`);
  if (filters.payment_method && SUPPLIER_PAYMENT_METHODS[filters.payment_method]) {
    where.push(`pp.payment_method = ${add(filters.payment_method)}`);
  }
  if (filters.status === 'annulled') where.push(`pp.status = 'annulled'`);
  else if (filters.status !== 'all') where.push(`pp.status = 'active'`);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `
    FROM purchase_payments pp
    JOIN purchases pu ON pu.id = pp.purchase_id
    JOIN suppliers s ON s.id = pu.supplier_id
    LEFT JOIN users reg_user ON reg_user.id = pp.user_id_registration
    LEFT JOIN users annul_user ON annul_user.id = pp.annulled_by
    ${whereSql}
  `;

  const totals = await pool.query(`
    SELECT COUNT(*)::int AS total,
           COALESCE(SUM(pp.amount) FILTER (WHERE pp.status = 'active'), 0)::numeric(12, 2) AS amount
    ${from}
  `, params);

  const listParams = [...params, limit, (page - 1) * limit];
  const { rows } = await pool.query(`
    SELECT
      pp.id, pp.purchase_id, to_char(pp.payment_date, 'YYYY-MM-DD') AS payment_date, pp.amount,
      pp.payment_method, pp.operation_number, pp.notes, pp.batch_code, pp.is_initial, pp.status,
      pp.voucher_path, pp.annul_reason, pp.annulled_at, annul_user.full_name AS annulled_by_name,
      pp.date_time_registration, reg_user.full_name AS registered_by_name,
      pu.purchase_number, pu.document_type, pu.document_number, pu.payment_condition,
      pu.status AS purchase_status, pu.supplier_id,
      s.business_name AS supplier_name, s.trade_name AS supplier_trade_name
    ${from}
    ORDER BY pp.payment_date DESC, pp.id DESC
    LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
  `, listParams);

  const total = totals.rows[0].total;
  return {
    data: rows,
    totals: { count: total, amount: toMoney(totals.rows[0].amount) },
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
};

// ------------------------------------------------------------------
// Validaciones
// ------------------------------------------------------------------

const validatePaymentInput = ({ amount, payment_method, payment_date }, today) => {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new PurchaseError('El monto del pago debe ser mayor a 0');
  if (!hasMaxTwoDecimals(value)) throw new PurchaseError('El monto del pago admite como máximo 2 decimales');
  if (!SUPPLIER_PAYMENT_METHODS[payment_method]) throw new PurchaseError('Selecciona el método de pago');
  if (!isValidDateStr(payment_date)) throw new PurchaseError('La fecha del pago no es válida');
  if (payment_date > today) throw new PurchaseError('La fecha del pago no puede ser posterior a hoy');
  return round2(value);
};

const findDuplicateDocument = async (client, { supplierId, documentType, documentNumber, excludeId = null }) => {
  if (!documentNumber || documentType === 'SIN_DOCUMENTO') return null;
  const params = [supplierId, documentType, documentNumber];
  let exclude = '';
  if (excludeId) {
    params.push(excludeId);
    exclude = `AND id <> $${params.length}`;
  }
  const { rows } = await client.query(`
    SELECT purchase_number FROM purchases
    WHERE supplier_id = $1 AND status = 'ACTIVA' AND document_type = $2
      AND UPPER(TRIM(document_number)) = UPPER(TRIM($3)) ${exclude}
    LIMIT 1
  `, params);
  return rows[0]?.purchase_number || null;
};

const normalizeHeader = (data, today) => {
  const supplierId = parseInt(data.supplier_id, 10);
  const warehouseId = parseInt(data.warehouse_id, 10);
  if (!supplierId) throw new PurchaseError('Selecciona el proveedor');
  if (!warehouseId) throw new PurchaseError('Selecciona el almacén de destino');

  const purchaseDate = data.purchase_date || today;
  if (!isValidDateStr(purchaseDate)) throw new PurchaseError('La fecha de la compra no es válida');
  if (purchaseDate > today) throw new PurchaseError('La fecha de la compra no puede ser posterior a hoy');

  const documentType = data.document_type || 'SIN_DOCUMENTO';
  if (!DOCUMENT_TYPES[documentType]) throw new PurchaseError('El tipo de documento no es válido');
  const documentNumber = cleanText(data.document_number, 60);
  if (documentType !== 'SIN_DOCUMENTO' && !documentNumber) {
    throw new PurchaseError(`Ingresa el número de ${DOCUMENT_TYPES[documentType].toLowerCase()}`);
  }

  const condition = data.payment_condition;
  if (!PAYMENT_CONDITIONS.includes(condition)) throw new PurchaseError('Indica si la compra es al contado o a crédito');

  let creditDays = 0;
  if (condition === 'CREDITO') {
    creditDays = parseInt(data.credit_days, 10);
    if (!Number.isInteger(creditDays) || creditDays < 1 || creditDays > MAX_CREDIT_DAYS) {
      throw new PurchaseError(`Los días de crédito deben estar entre 1 y ${MAX_CREDIT_DAYS}`);
    }
  }

  return {
    supplierId,
    warehouseId,
    purchaseDate,
    documentType,
    documentNumber: documentType === 'SIN_DOCUMENTO' ? null : documentNumber,
    condition,
    creditDays,
    notes: cleanText(data.notes, 1000)
  };
};

const normalizeItems = (items, productsById) => {
  if (!Array.isArray(items) || items.length === 0) throw new PurchaseError('Agrega al menos un producto a la compra');

  const seen = new Set();
  return items.map((item, index) => {
    const productId = parseInt(item.product_id, 10);
    const product = productsById.get(productId);
    const position = `Producto ${index + 1}`;
    if (!product) throw new PurchaseError(`${position}: el producto no existe o fue eliminado`);
    if (seen.has(productId)) throw new PurchaseError(`"${product.name}" está repetido en la compra`);
    seen.add(productId);

    const envase = isEnvaseType(product.product_type);
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new PurchaseError(`"${product.name}": la cantidad debe ser mayor a 0`);
    }
    if ((envase || !product.allows_decimals) && !Number.isInteger(quantity)) {
      throw new PurchaseError(`"${product.name}": la cantidad debe ser un número entero`);
    }
    if (!hasMaxTwoDecimals(quantity)) throw new PurchaseError(`"${product.name}": la cantidad admite como máximo 2 decimales`);

    let emptiesGiven = 0;
    if (envase) {
      emptiesGiven = Number(item.empties_given || 0);
      if (!Number.isInteger(emptiesGiven) || emptiesGiven < 0) {
        throw new PurchaseError(`"${product.name}": los vacíos entregados deben ser un número entero`);
      }
    }

    const unitCost = Number(item.unit_cost);
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      throw new PurchaseError(`"${product.name}": ingresa un precio unitario válido`);
    }
    if (!hasMaxTwoDecimals(unitCost)) throw new PurchaseError(`"${product.name}": el precio admite como máximo 2 decimales`);

    return {
      product,
      productId,
      envase,
      quantity,
      emptiesGiven,
      unitCost: round2(unitCost),
      subtotal: round2(quantity * unitCost)
    };
  });
};

/**
 * Partes del pago del día de una compra: un solo método, o varios si es pago mixto
 * (mismas reglas que el cobro unificado: utils/mixedPayment.js). Cada parte se guarda como
 * un pago de la compra, así lo pagado, el saldo y los filtros por método siguen igual.
 */
const buildInitialPaymentParts = (data, initialPayment, condition) => {
  if (initialPayment <= 0) return [];

  if (String(data.payment_method || '').toUpperCase() === MIXED_METHOD) {
    return parseMixedPaymentDetails(data.mixed_payment_details, {
      allowedMethods: Object.keys(SUPPLIER_PAYMENT_METHODS),
      expectedTotal: initialPayment,
      totalLabel: condition === 'CONTADO' ? 'el total de la compra' : 'el monto pagado hoy',
      extraFields: ['operation_number'],
      makeError: (message) => new PurchaseError(message)
    }).map(part => ({
      method: part.method,
      amount: part.amount,
      operationNumber: cleanText(part.operation_number, 60)
    }));
  }

  if (!SUPPLIER_PAYMENT_METHODS[data.payment_method]) throw new PurchaseError('Selecciona el método de pago');
  return [{
    method: data.payment_method,
    amount: initialPayment,
    operationNumber: cleanText(data.operation_number, 60)
  }];
};

// ------------------------------------------------------------------
// Registrar compra
// ------------------------------------------------------------------

const create = async (data, userId, vouchers = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const today = await getLimaToday(client);
    const header = normalizeHeader(data, today);

    const supplier = (await client.query('SELECT id, business_name, status FROM suppliers WHERE id = $1', [header.supplierId])).rows[0];
    if (!supplier || supplier.status !== 'active') throw new PurchaseError('El proveedor no existe o está inactivo');

    const warehouse = (await client.query('SELECT id, name, status FROM warehouses WHERE id = $1', [header.warehouseId])).rows[0];
    if (!warehouse || warehouse.status !== 'active') throw new PurchaseError('El almacén no existe o está inactivo');

    const productIds = (Array.isArray(data.items) ? data.items : [])
      .map(item => parseInt(item.product_id, 10))
      .filter(Boolean);
    const productsResult = await client.query(`
      SELECT p.id, p.name, p.code, p.product_type, p.cost, COALESCE(mu.allows_decimals, FALSE) AS allows_decimals
      FROM products p
      LEFT JOIN measurement_units mu ON mu.id = p.unit_id
      WHERE p.id = ANY($1::int[]) AND p.status <> 'deleted'
    `, [productIds]);
    const productsById = new Map(productsResult.rows.map(p => [p.id, p]));
    const items = normalizeItems(data.items, productsById);

    const total = round2(items.reduce((sum, item) => sum + item.subtotal, 0));
    if (header.condition === 'CREDITO' && total <= 0) {
      throw new PurchaseError('Una compra a crédito debe tener un total mayor a 0');
    }

    // Pago del día: contado = total; crédito = adelanto opcional
    let initialPayment = 0;
    if (header.condition === 'CONTADO') {
      initialPayment = total;
    } else if (data.initial_payment !== undefined && data.initial_payment !== null && data.initial_payment !== '') {
      initialPayment = Number(data.initial_payment);
      if (!Number.isFinite(initialPayment) || initialPayment < 0) throw new PurchaseError('El monto pagado hoy no es válido');
      if (!hasMaxTwoDecimals(initialPayment)) throw new PurchaseError('El monto pagado hoy admite como máximo 2 decimales');
      initialPayment = round2(initialPayment);
      if (initialPayment > total + MONEY_EPSILON) throw new PurchaseError('El monto pagado hoy no puede superar el total de la compra');
    }
    const paymentParts = buildInitialPaymentParts(data, initialPayment, header.condition);

    const duplicate = await findDuplicateDocument(client, {
      supplierId: header.supplierId,
      documentType: header.documentType,
      documentNumber: header.documentNumber
    });
    if (duplicate) {
      throw new PurchaseError(`Ya registraste ${getDocumentLabel(header.documentType, header.documentNumber)} de este proveedor (${duplicate})`, 409);
    }

    const updateCosts = data.update_costs !== false;

    const purchaseResult = await client.query(`
      INSERT INTO purchases (
        supplier_id, warehouse_id, purchase_date, document_type, document_number,
        payment_condition, credit_days, due_date, total, notes, status, user_id_registration
      ) VALUES (
        $1, $2, $3::date, $4, $5, $6::varchar, $7,
        CASE WHEN $6::varchar = 'CREDITO' THEN $3::date + $7::int ELSE NULL END,
        $8, $9, 'ACTIVA', $10
      )
      RETURNING id, purchase_number
    `, [
      header.supplierId, header.warehouseId, header.purchaseDate, header.documentType, header.documentNumber,
      header.condition, header.creditDays, total, header.notes, userId
    ]);
    const { id: purchaseId, purchase_number: purchaseNumber } = purchaseResult.rows[0];
    const documentLabel = getDocumentLabel(header.documentType, header.documentNumber);
    const reason = `Compra ${purchaseNumber}`;

    for (const item of items) {
      const previousCost = item.product.cost !== null ? round2(item.product.cost) : null;
      const costChanged = updateCosts && (previousCost === null || Math.abs(previousCost - item.unitCost) > MONEY_EPSILON);
      if (costChanged) {
        await client.query(`
          UPDATE products SET cost = $1, user_id_modification = $2, date_time_modification = NOW()
          WHERE id = $3
        `, [item.unitCost, userId, item.productId]);
      }

      // Movimiento de inventario (mismo servicio que el resto del sistema)
      const movement = await inventoryService.updateStock({
        product_id: item.productId,
        warehouse_id: header.warehouseId,
        movement_type: 'ENTRADA',
        quantity: item.quantity,
        quantity_full: item.envase ? item.quantity : 0,
        quantity_empty: 0,
        empties_given: item.envase ? item.emptiesGiven : 0,
        supplier_id: header.supplierId,
        purchase_id: purchaseId,
        reason,
        reference_document: documentLabel
      }, userId, client);

      // Saldo de envases con el proveedor (Préstamos Proveedores)
      if (item.envase) {
        await inventoryModel.registerSupplierEmptyExchange({
          supplier_id: header.supplierId,
          product_id: item.productId,
          quantity_full: item.quantity,
          empties_given: item.emptiesGiven,
          inventory_movement_id: movement.id,
          notes: `${reason} · ${item.product.name}`
        }, userId, client);
      }

      await client.query(`
        INSERT INTO purchase_items (
          purchase_id, product_id, quantity, empties_given, unit_cost, subtotal,
          previous_cost, cost_updated, inventory_movement_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [
        purchaseId, item.productId, item.quantity, item.emptiesGiven, item.unitCost, item.subtotal,
        previousCost, costChanged, movement.id
      ]);
    }

    // Pago del día: una fila por método (un pago mixto comparte el mismo código PM-…)
    const paymentNote = header.condition === 'CONTADO' ? 'Pago al contado' : 'Pago inicial (adelanto)';
    const mixedBatchCode = paymentParts.length > 1 ? `${MIXED_BATCH_PREFIX}${Date.now().toString(36).toUpperCase()}` : null;
    for (const part of paymentParts) {
      await client.query(`
        INSERT INTO purchase_payments (
          purchase_id, payment_date, amount, payment_method, operation_number, notes,
          batch_code, is_initial, status, user_id_registration, voucher_path
        ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, TRUE, 'active', $8, $9)
      `, [
        purchaseId, header.purchaseDate, part.amount, part.method, part.operationNumber,
        paymentNote, mixedBatchCode, userId, voucherForMethod(vouchers, part.method, paymentParts.length === 1)
      ]);
    }

    await client.query('COMMIT');
    return getById(purchaseId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------------
// Editar datos del documento / crédito (no toca productos ni montos)
// ------------------------------------------------------------------

const update = async (id, data, userId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = (await client.query('SELECT * FROM purchases WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!current) throw new PurchaseError('Compra no encontrada', 404);
    if (current.status !== 'ACTIVA') throw new PurchaseError('No se puede editar una compra anulada', 409);

    const documentType = data.document_type !== undefined ? data.document_type : current.document_type;
    if (!DOCUMENT_TYPES[documentType]) throw new PurchaseError('El tipo de documento no es válido');
    let documentNumber = data.document_number !== undefined ? cleanText(data.document_number, 60) : current.document_number;
    if (documentType === 'SIN_DOCUMENTO') documentNumber = null;
    else if (!documentNumber) throw new PurchaseError(`Ingresa el número de ${DOCUMENT_TYPES[documentType].toLowerCase()}`);

    let creditDays = current.credit_days;
    if (data.credit_days !== undefined && current.payment_condition === 'CREDITO') {
      creditDays = parseInt(data.credit_days, 10);
      if (!Number.isInteger(creditDays) || creditDays < 1 || creditDays > MAX_CREDIT_DAYS) {
        throw new PurchaseError(`Los días de crédito deben estar entre 1 y ${MAX_CREDIT_DAYS}`);
      }
    }
    const notes = data.notes !== undefined ? cleanText(data.notes, 1000) : current.notes;

    const duplicate = await findDuplicateDocument(client, {
      supplierId: current.supplier_id, documentType, documentNumber, excludeId: id
    });
    if (duplicate) {
      throw new PurchaseError(`Ya registraste ${getDocumentLabel(documentType, documentNumber)} de este proveedor (${duplicate})`, 409);
    }

    await client.query(`
      UPDATE purchases
      SET document_type = $2, document_number = $3, credit_days = $4,
          due_date = CASE WHEN payment_condition = 'CREDITO' THEN purchase_date + $4::int ELSE NULL END,
          notes = $5, user_id_modification = $6, date_time_modification = NOW()
      WHERE id = $1
    `, [id, documentType, documentNumber, creditDays, notes, userId]);

    // El documento también figura en los movimientos de inventario de la compra
    await client.query(`
      UPDATE inventory_movements SET reference_document = $2, user_id_modification = $3, date_time_modification = NOW()
      WHERE purchase_id = $1
    `, [id, getDocumentLabel(documentType, documentNumber), userId]);

    await client.query('COMMIT');
    return getById(id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------------
// Pagos
// ------------------------------------------------------------------

const getActivePaid = async (client, purchaseId) => {
  const { rows } = await client.query(`
    SELECT COALESCE(SUM(amount), 0)::numeric(12, 2) AS paid
    FROM purchase_payments WHERE purchase_id = $1 AND status = 'active'
  `, [purchaseId]);
  return toMoney(rows[0].paid);
};

const addPayment = async (purchaseId, data, userId, vouchers = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const today = await getLimaToday(client);
    const paymentDate = data.payment_date || today;
    const amount = validatePaymentInput({ ...data, payment_date: paymentDate }, today);

    const purchase = (await client.query(`
      SELECT id, purchase_number, total, status, to_char(purchase_date, 'YYYY-MM-DD') AS purchase_date
      FROM purchases WHERE id = $1 FOR UPDATE
    `, [purchaseId])).rows[0];
    if (!purchase) throw new PurchaseError('Compra no encontrada', 404);
    if (purchase.status !== 'ACTIVA') throw new PurchaseError('No se pueden registrar pagos en una compra anulada', 409);
    if (paymentDate < purchase.purchase_date) {
      throw new PurchaseError('La fecha del pago no puede ser anterior a la fecha de la compra');
    }

    const balance = round2(toMoney(purchase.total) - await getActivePaid(client, purchaseId));
    if (balance <= 0) throw new PurchaseError('Esta compra ya está pagada', 409);
    if (amount > balance + MONEY_EPSILON) {
      throw new PurchaseError(`El pago (S/ ${amount.toFixed(2)}) supera el saldo pendiente (S/ ${balance.toFixed(2)})`);
    }

    await client.query(`
      INSERT INTO purchase_payments (
        purchase_id, payment_date, amount, payment_method, operation_number, notes, status,
        user_id_registration, voucher_path
      ) VALUES ($1, $2::date, $3, $4, $5, $6, 'active', $7, $8)
    `, [
      purchaseId, paymentDate, amount, data.payment_method, cleanText(data.operation_number, 60),
      cleanText(data.notes, 255), userId, voucherForMethod(vouchers, data.payment_method, true)
    ]);

    await client.query('COMMIT');
    return getById(purchaseId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Pago a un proveedor que se aplica a sus compras pendientes, de la más antigua a la más nueva
 * (primero las que vencen antes). Cada parte queda como un pago de esa compra con el mismo código.
 */
const paySupplier = async (data, userId, vouchers = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const today = await getLimaToday(client);
    const paymentDate = data.payment_date || today;
    const amount = validatePaymentInput({ ...data, payment_date: paymentDate }, today);
    const supplierId = parseInt(data.supplier_id, 10);
    if (!supplierId) throw new PurchaseError('Selecciona el proveedor');

    const locked = await client.query(`
      SELECT id FROM purchases
      WHERE supplier_id = $1 AND status = 'ACTIVA' AND purchase_date <= $2::date
      ORDER BY COALESCE(due_date, purchase_date), purchase_date, id
      FOR UPDATE
    `, [supplierId, paymentDate]);
    const ids = locked.rows.map(r => r.id);
    if (!ids.length) throw new PurchaseError('Este proveedor no tiene compras pendientes de pago', 409);

    const { rows: pending } = await client.query(`
      SELECT pu.id, pu.purchase_number,
             (pu.total - COALESCE(SUM(pp.amount) FILTER (WHERE pp.status = 'active'), 0))::numeric(12, 2) AS balance
      FROM purchases pu
      LEFT JOIN purchase_payments pp ON pp.purchase_id = pu.id
      WHERE pu.id = ANY($1::int[])
      GROUP BY pu.id
      HAVING pu.total - COALESCE(SUM(pp.amount) FILTER (WHERE pp.status = 'active'), 0) > 0
      ORDER BY array_position($1::int[], pu.id)
    `, [ids]);

    const totalBalance = round2(pending.reduce((sum, p) => sum + toMoney(p.balance), 0));
    if (totalBalance <= 0) throw new PurchaseError('Este proveedor no tiene compras pendientes de pago', 409);
    if (amount > totalBalance + MONEY_EPSILON) {
      throw new PurchaseError(`El pago (S/ ${amount.toFixed(2)}) supera la deuda con el proveedor (S/ ${totalBalance.toFixed(2)})`);
    }

    const batchCode = `${SUPPLIER_BATCH_PREFIX}${Date.now().toString(36).toUpperCase()}`;
    // Es una sola transferencia/depósito: todas las partes llevan el mismo comprobante
    const voucherPath = voucherForMethod(vouchers, data.payment_method, true);
    const allocations = [];
    let remaining = amount;
    for (const purchase of pending) {
      if (remaining <= MONEY_EPSILON) break;
      const part = round2(Math.min(remaining, toMoney(purchase.balance)));
      await client.query(`
        INSERT INTO purchase_payments (
          purchase_id, payment_date, amount, payment_method, operation_number, notes, batch_code,
          status, user_id_registration, voucher_path
        ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, 'active', $8, $9)
      `, [purchase.id, paymentDate, part, data.payment_method, cleanText(data.operation_number, 60),
        cleanText(data.notes, 255), batchCode, userId, voucherPath]);
      allocations.push({ purchase_id: purchase.id, purchase_number: purchase.purchase_number, amount: part });
      remaining = round2(remaining - part);
    }

    await client.query('COMMIT');
    return { batch_code: batchCode, amount, allocations };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const annulPayment = async (paymentId, reason, userId) => {
  const annulReason = cleanText(reason, 255);
  if (!annulReason || annulReason.length < 5) throw new PurchaseError('Indica el motivo de la anulación (mínimo 5 caracteres)');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const payment = (await client.query(`
      SELECT pp.id, pp.status, pp.purchase_id, pu.status AS purchase_status
      FROM purchase_payments pp JOIN purchases pu ON pu.id = pp.purchase_id
      WHERE pp.id = $1 FOR UPDATE OF pp
    `, [paymentId])).rows[0];
    if (!payment) throw new PurchaseError('Pago no encontrado', 404);
    if (payment.status !== 'active') throw new PurchaseError('El pago ya está anulado', 409);
    if (payment.purchase_status !== 'ACTIVA') throw new PurchaseError('La compra de este pago está anulada', 409);

    await client.query(`
      UPDATE purchase_payments
      SET status = 'annulled', annul_reason = $2, annulled_at = NOW(), annulled_by = $3
      WHERE id = $1
    `, [paymentId, annulReason, userId]);

    await client.query('COMMIT');
    return getById(payment.purchase_id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Adjunta (o cambia) el comprobante de un pago ya registrado. Un pago al proveedor repartido
 * entre varias compras (PG-…) es una sola operación: el comprobante queda en todas sus partes.
 * Devuelve la compra actualizada y los comprobantes reemplazados que ya ningún pago usa
 * (el controlador los borra de S3 después del COMMIT).
 */
const attachPaymentVoucher = async (paymentId, voucherPath, userId) => {
  if (!voucherPath) throw new PurchaseError('Adjunta la imagen o el PDF del comprobante');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const payment = (await client.query(`
      SELECT pp.id, pp.status, pp.purchase_id, pp.batch_code, pu.status AS purchase_status
      FROM purchase_payments pp JOIN purchases pu ON pu.id = pp.purchase_id
      WHERE pp.id = $1 FOR UPDATE OF pp
    `, [paymentId])).rows[0];
    if (!payment) throw new PurchaseError('Pago no encontrado', 404);
    if (payment.status !== 'active' || payment.purchase_status !== 'ACTIVA') {
      throw new PurchaseError('No se puede adjuntar un comprobante a un pago anulado', 409);
    }

    const sharedBatch = Boolean(payment.batch_code && payment.batch_code.startsWith(SUPPLIER_BATCH_PREFIX));
    const { rows: targets } = await client.query(`
      SELECT id, voucher_path FROM purchase_payments
      WHERE ${sharedBatch ? 'batch_code = $1' : 'id = $1'}
      FOR UPDATE
    `, [sharedBatch ? payment.batch_code : paymentId]);
    const targetIds = targets.map(row => row.id);

    await client.query(
      'UPDATE purchase_payments SET voucher_path = $2 WHERE id = ANY($1::int[])',
      [targetIds, voucherPath]
    );

    // Comprobantes anteriores que ya no usa ningún pago
    const previous = [...new Set(targets.map(row => row.voucher_path).filter(p => p && p !== voucherPath))];
    let replacedVouchers = [];
    if (previous.length) {
      const { rows: stillUsed } = await client.query(
        'SELECT DISTINCT voucher_path FROM purchase_payments WHERE voucher_path = ANY($1::varchar[])',
        [previous]
      );
      const used = new Set(stillUsed.map(row => row.voucher_path));
      replacedVouchers = previous.filter(p => !used.has(p));
    }

    await client.query('COMMIT');
    return {
      purchase: await getById(payment.purchase_id),
      updatedCount: targetIds.length,
      replacedVouchers
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------------
// Anular compra: revierte stock, vacíos, saldo de envases y pagos
// ------------------------------------------------------------------

const annul = async (id, reason, userId) => {
  const cancelReason = cleanText(reason, 255);
  if (!cancelReason || cancelReason.length < 5) throw new PurchaseError('Indica el motivo de la anulación (mínimo 5 caracteres)');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const purchase = (await client.query('SELECT * FROM purchases WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!purchase) throw new PurchaseError('Compra no encontrada', 404);
    if (purchase.status !== 'ACTIVA') throw new PurchaseError('La compra ya está anulada', 409);

    const items = (await client.query(`
      SELECT pi.*, p.name AS product_name, p.product_type
      FROM purchase_items pi JOIN products p ON p.id = pi.product_id
      WHERE pi.purchase_id = $1 ORDER BY pi.id
    `, [id])).rows;

    const documentLabel = getDocumentLabel(purchase.document_type, purchase.document_number);
    const reasonText = `Anulación de compra ${purchase.purchase_number}`;

    for (const item of items) {
      const envase = isEnvaseType(item.product_type);
      const quantity = Number(item.quantity);
      let reversal;
      try {
        reversal = await inventoryService.updateStock({
          product_id: item.product_id,
          warehouse_id: purchase.warehouse_id,
          movement_type: 'SALIDA',
          quantity,
          quantity_full: envase ? quantity : 0,
          // Los vacíos que se entregaron al proveedor vuelven al almacén
          quantity_empty: envase ? item.empties_given : 0,
          supplier_id: purchase.supplier_id,
          purchase_id: purchase.id,
          reason: reasonText,
          reference_document: documentLabel
        }, userId, client);
      } catch (error) {
        throw new PurchaseError(`No se puede anular: "${item.product_name}" ya no tiene stock suficiente en el almacén (${error.message})`, 409);
      }

      if (envase) {
        // Intercambio inverso: deshace la diferencia llenos/vacíos que generó la compra
        await inventoryModel.registerSupplierEmptyExchange({
          supplier_id: purchase.supplier_id,
          product_id: item.product_id,
          quantity_full: item.empties_given,
          empties_given: quantity,
          inventory_movement_id: reversal.id,
          notes: `${reasonText} · ${item.product_name}`
        }, userId, client);
      }

      // Si la compra cambió el costo y nadie lo volvió a cambiar, se restaura el costo anterior
      if (item.cost_updated && item.previous_cost !== null) {
        await client.query(`
          UPDATE products SET cost = $1, user_id_modification = $2, date_time_modification = NOW()
          WHERE id = $3 AND cost = $4
        `, [item.previous_cost, userId, item.product_id, item.unit_cost]);
      }

      await client.query('UPDATE purchase_items SET reversal_movement_id = $2 WHERE id = $1', [item.id, reversal.id]);
    }

    await client.query(`
      UPDATE purchase_payments
      SET status = 'annulled', annul_reason = $2, annulled_at = NOW(), annulled_by = $3
      WHERE purchase_id = $1 AND status = 'active'
    `, [id, `Compra anulada: ${cancelReason}`.slice(0, 255), userId]);

    await client.query(`
      UPDATE purchases
      SET status = 'ANULADA', cancel_reason = $2, cancelled_at = NOW(), cancelled_by = $3,
          user_id_modification = $3, date_time_modification = NOW()
      WHERE id = $1
    `, [id, cancelReason, userId]);

    await client.query('COMMIT');
    return getById(id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  PurchaseError,
  getAll,
  getStats,
  getById,
  getPayables,
  getPayments,
  create,
  update,
  addPayment,
  paySupplier,
  annulPayment,
  attachPaymentVoucher,
  annul
};
