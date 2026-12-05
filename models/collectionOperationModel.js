const pool = require('../config/db');
const cashRegisterModel = require('./cashRegisterModel');
const customerCreditModel = require('./customerCreditModel');
const paymentMethodConfigModel = require('./paymentMethodConfigModel');
const containerReturnService = require('../services/containerReturnService');
const { MIXED_METHOD, parseMixedPaymentDetails } = require('../utils/mixedPayment');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

/**
 * COBRO Y DEVOLUCIÓN UNIFICADOS (repartidor)
 *
 * Una operación puede cobrar dinero, recibir balones vacíos y recibir bidones vacíos, en cualquier
 * combinación, en UNA sola transacción (todo o nada). Reutiliza la lógica existente:
 *   dinero  → customerCreditModel.createPayment (libro de créditos) + caja del repartidor
 *   envases → containerReturnService.applyCustomerReturn (préstamos, devoluciones y stock de vacíos)
 * El encabezado customer_collection_operations agrupa la operación para trazabilidad.
 */

const LIMA_TZ = 'America/Lima';
const VOUCHER_EXEMPT = ['EFECTIVO'];
const FISE_METHODS = ['FISE', 'VALE_FISE'];

const httpError = (status, message, extra = {}) => {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
};

const toInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const toQty = (v) => {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
};
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const isValidDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

// ============================================================
// Consultas para el repartidor
// ============================================================

const PENDING_LOANS_CTE = `
  pending_loans AS (
    SELECT customer_id,
           COALESCE(SUM(quantity - quantity_returned) FILTER (WHERE container_type = 'BALON_GAS'), 0)::int AS balloons,
           COALESCE(SUM(quantity - quantity_returned) FILTER (WHERE container_type = 'BIDON_AGUA'), 0)::int AS bidons,
           MIN(date_time_register) AS oldest_loan_at
    FROM customer_loans
    WHERE debt_type = 'NOS_DEBEN' AND status IN (1, 2) AND quantity > quantity_returned
    GROUP BY customer_id
  )
`;

const CUSTOMER_COLUMNS = `
  c.id, u.full_name, u.phone, c.dni, c.address, c.district, c.reference, c.latitude, c.longitude,
  c.pending_debt::float AS pending_debt, COALESCE(od.overdue_debt, 0)::float AS overdue_debt,
  c.payment_behavior, c.credit_limit::float AS credit_limit,
  COALESCE(pl.balloons, 0) AS balloons_pending, COALESCE(pl.bidons, 0) AS bidons_pending, pl.oldest_loan_at,
  asg.id AS assignment_id, asg.assigned_to, asg_user.full_name AS assigned_to_name
`;

const CUSTOMER_FROM = `
  FROM customers c
  JOIN users u ON u.id = c.user_id
  LEFT JOIN pending_loans pl ON pl.customer_id = c.id
  ${customerCreditModel.OVERDUE_DEBT_JOIN}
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

/** Datos del cliente donde buscan los cobros (los del módulo Clientes + referencia) */
const COLLECTION_CUSTOMER_HAYSTACK_SQL = searchHaystackSql(customerSearchColumns('u', 'c'), 'c.reference');

/** Clientes con algo pendiente: deuda en soles, balones vacíos o bidones vacíos. */
const listCustomers = async ({ search, userId }) => {
  const params = [userId];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  const searchSql = searchConditions(search, addParam, COLLECTION_CUSTOMER_HAYSTACK_SQL)
    .map((condition) => `AND ${condition}`)
    .join(' ');
  const { rows } = await pool.query(`
    WITH ${PENDING_LOANS_CTE}
    SELECT ${CUSTOMER_COLUMNS}
    ${CUSTOMER_FROM}
    WHERE c.status = 'active'
      AND (c.pending_debt > 0 OR pl.customer_id IS NOT NULL)
      ${searchSql}
    ORDER BY (asg.assigned_to = $1) DESC NULLS LAST,
             COALESCE(od.overdue_debt, 0) DESC,
             c.pending_debt DESC,
             (COALESCE(pl.balloons, 0) + COALESCE(pl.bidons, 0)) DESC,
             u.full_name
    LIMIT 300
  `, params);

  const summary = rows.reduce((acc, r) => ({
    customers: acc.customers + 1,
    debt: round2(acc.debt + r.pending_debt),
    balloons: acc.balloons + r.balloons_pending,
    bidons: acc.bidons + r.bidons_pending
  }), { customers: 0, debt: 0, balloons: 0, bidons: 0 });

  return { customers: rows, summary };
};

/** Datos frescos del cliente para el formulario + estado de la caja del repartidor. */
const getCustomerForCollection = async (customerId, userId) => {
  const { rows } = await pool.query(`
    WITH ${PENDING_LOANS_CTE}
    SELECT ${CUSTOMER_COLUMNS}
    ${CUSTOMER_FROM}
    WHERE c.id = $1
  `, [customerId]);
  const customer = rows[0];
  if (!customer) throw httpError(404, 'Cliente no encontrado');

  const [register, warehouses, methods, lastOps] = await Promise.all([
    pool.query(`SELECT id FROM cash_registers WHERE user_id = $1 AND register_status = 'ABIERTA' AND status = 'active' LIMIT 1`, [userId]),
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
    `, [customerId])
  ]);

  return {
    customer,
    has_open_register: register.rows.length > 0,
    warehouses: warehouses.rows,
    payment_methods: methods,
    last_operations: lastOps.rows
  };
};

/** Métodos con los que se puede cobrar una deuda: efectivo + los activos configurados (nunca crédito). */
const getAllowedMethods = async () => {
  const configured = await paymentMethodConfigModel.getActivePaymentMethods();
  const methods = ['EFECTIVO'];
  configured.forEach((m) => {
    if (!['EFECTIVO', 'CREDITO', 'MIXTO'].includes(m.method_type) && !methods.includes(m.method_type)) methods.push(m.method_type);
  });
  return methods;
};

const OPERATION_SELECT = `
  SELECT o.id, o.operation_number, o.customer_id, o.collected_by, o.cash_register_id,
         o.amount::float AS amount, o.payment_method, o.mixed_payment_details, o.voucher_path, o.fise_dni,
         o.credit_transaction_id, o.debt_before::float AS debt_before, o.debt_after::float AS debt_after,
         o.balloons_returned, o.bidons_returned, o.balloons_before, o.balloons_after,
         o.bidons_before, o.bidons_after, o.warehouse_id, w.name AS warehouse_name,
         o.notes, o.date_time_registration, o.user_id_registration,
         u.full_name AS customer_name, u.phone AS customer_phone, c.address AS customer_address, c.district AS customer_district,
         col.full_name AS collected_by_name, reg.full_name AS registered_by_name
  FROM customer_collection_operations o
  JOIN customers c ON c.id = o.customer_id
  JOIN users u ON u.id = c.user_id
  JOIN users col ON col.id = o.collected_by
  LEFT JOIN users reg ON reg.id = o.user_id_registration
  LEFT JOIN warehouses w ON w.id = o.warehouse_id
`;

const getOperationById = async (id, db = pool) => {
  const { rows } = await db.query(`${OPERATION_SELECT} WHERE o.id = $1`, [id]);
  return rows[0] || null;
};

/**
 * Cobros y devoluciones registrados por OTROS flujos (sin operación CD-): cobro de crédito anterior,
 * cobro de deuda o devolución automática al entregar un pedido. Mismas fuentes y criterios que el
 * reporte de Gerencia (getReport) y la caja, excluyendo lo que ya pertenece a una operación CD-.
 * Se agrupa por cliente + instante de la transacción (NOW() es el mismo dentro de una transacción),
 * así el cobro y la devolución hechos en el mismo registro salen juntos y nada se repite.
 * $1 = usuario, $2 = días hacia atrás (incluye hoy).
 */
const LEGACY_ACTIVITY_SQL = `
  WITH legacy_moves AS (
    SELECT t.customer_id, t.collection_date AS moved_at, t.id AS tx_id, t.amount, t.payment_method,
           t.previous_debt, t.new_debt, t.order_id, NULL::varchar AS container_type, 0 AS quantity, NULL::text AS notes
    FROM customer_credit_transactions t
    WHERE t.transaction_type = 'ABONO' AND t.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL') AND t.status = 'active'
      AND t.collection_operation_id IS NULL AND t.collected_by = $1
      AND (t.collection_date AT TIME ZONE '${LIMA_TZ}')::date >= (NOW() AT TIME ZONE '${LIMA_TZ}')::date - ($2::int - 1)
    UNION ALL
    SELECT r.customer_id, r.date_time_registration, NULL, NULL, NULL, NULL, NULL, NULL,
           l.container_type, r.quantity_returned, r.notes
    FROM customer_loan_returns r
    JOIN customer_loans l ON l.id = r.customer_loan_id
    WHERE r.status = 'active' AND l.debt_type = 'NOS_DEBEN'
      AND r.collection_operation_id IS NULL AND r.returned_by = $1
      AND (r.date_time_registration AT TIME ZONE '${LIMA_TZ}')::date >= (NOW() AT TIME ZONE '${LIMA_TZ}')::date - ($2::int - 1)
  ),
  legacy AS (
    SELECT customer_id, moved_at,
           MIN(tx_id) AS credit_transaction_id,
           COALESCE(SUM(amount), 0)::float AS amount,
           MAX(payment_method) AS payment_method,
           MAX(previous_debt)::float AS debt_before,
           MIN(new_debt)::float AS debt_after,
           MAX(order_id) AS order_id,
           COALESCE(SUM(quantity) FILTER (WHERE container_type = 'BALON_GAS'), 0)::int AS balloons_returned,
           COALESCE(SUM(quantity) FILTER (WHERE container_type = 'BIDON_AGUA'), 0)::int AS bidons_returned,
           COALESCE(BOOL_OR(notes ILIKE '%entrega%'), FALSE) AS returned_on_delivery
    FROM legacy_moves
    GROUP BY customer_id, moved_at
  )
  SELECT lg.*, ord.order_number,
         u.full_name AS customer_name, u.phone AS customer_phone, c.address AS customer_address, c.district AS customer_district
  FROM legacy lg
  JOIN customers c ON c.id = lg.customer_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN orders ord ON ord.id = lg.order_id
`;

/** Origen de un registro de otros flujos; si cobró y recibió envases a la vez, lo dice junto */
const legacyOriginLabel = (row) => {
  const containers = (Number(row.balloons_returned) || 0) + (Number(row.bidons_returned) || 0);
  if (row.amount > 0) {
    const label = row.order_id ? 'Cobro en entrega' : 'Cobro de crédito';
    return containers > 0 ? `${label} y devolución` : label;
  }
  return row.returned_on_delivery ? 'Devolución en entrega' : 'Devolución de envases';
};

/**
 * Pestaña "Pagados" del repartidor: operaciones CD- + cobros y devoluciones de los otros flujos,
 * con la misma forma. En los registros de otros flujos el saldo de envases antes/después no existe
 * (balloons_after/bidons_after = null) y la deuda después solo se conoce si hubo cobro.
 */
const listMyOperations = async (userId, days = 7) => {
  const span = Math.min(Math.max(parseInt(days, 10) || 7, 1), 60);
  const [operations, legacy] = await Promise.all([
    pool.query(`
      ${OPERATION_SELECT}
      WHERE o.collected_by = $1 AND o.status = 'active'
        AND (o.date_time_registration AT TIME ZONE '${LIMA_TZ}')::date >= (NOW() AT TIME ZONE '${LIMA_TZ}')::date - ($2::int - 1)
    `, [userId, span]),
    pool.query(LEGACY_ACTIVITY_SQL, [userId, span])
  ]);

  const rows = [
    ...operations.rows.map((op) => ({ ...op, source: 'OPERATION', origin_label: null, order_number: null })),
    ...legacy.rows.map((row) => ({
      source: 'LEGACY',
      id: `L-${row.customer_id}-${new Date(row.moved_at).getTime()}`,
      operation_number: null,
      origin_label: legacyOriginLabel(row),
      order_number: row.order_number || null,
      customer_id: row.customer_id,
      collected_by: userId,
      amount: row.amount,
      payment_method: row.amount > 0 ? row.payment_method : null,
      credit_transaction_id: row.credit_transaction_id,
      debt_before: row.amount > 0 ? row.debt_before : null,
      debt_after: row.amount > 0 ? row.debt_after : null,
      balloons_returned: row.balloons_returned,
      bidons_returned: row.bidons_returned,
      balloons_after: null,
      bidons_after: null,
      date_time_registration: row.moved_at,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_address: row.customer_address,
      customer_district: row.customer_district
    }))
  ];

  rows.sort((a, b) => new Date(b.date_time_registration) - new Date(a.date_time_registration));
  return rows.slice(0, 200);
};

// ============================================================
// Registro de la operación (todo o nada)
// ============================================================

/**
 * El repartidor siempre adjunta el comprobante de lo que no es efectivo. Gerencia y Base
 * registran pagos que a veces ya validaron por otro medio: para ellos solo es obligatoria
 * la foto del vale FISE (misma regla que tenía su formulario de pago).
 */
const needsVoucher = (method, strictVouchers) => (strictVouchers
  ? !VOUCHER_EXEMPT.includes(method)
  : FISE_METHODS.includes(method));

const validatePayment = async (input, amount, voucherPaths, { strictVouchers = true } = {}) => {
  if (amount <= 0) return null;
  const allowed = await getAllowedMethods();
  const method = String(input.payment_method || '').toUpperCase();

  if (method === MIXED_METHOD) {
    // Reglas compartidas del pago mixto (utils/mixedPayment.js)
    const clean = parseMixedPaymentDetails(input.mixed_payment_details, {
      allowedMethods: allowed,
      expectedTotal: amount,
      totalLabel: 'el monto a cobrar',
      makeError: (message) => httpError(400, message)
    });
    for (const d of clean) {
      if (needsVoucher(d.method, strictVouchers) && !voucherPaths[d.method]) {
        throw httpError(400, `Adjunta el comprobante del pago con ${d.method}`);
      }
    }
    return {
      method: 'MIXTO',
      mixed: clean,
      voucherPath: Object.keys(voucherPaths).length ? JSON.stringify(voucherPaths) : null,
      fiseDni: null
    };
  }

  if (!allowed.includes(method)) throw httpError(400, 'Selecciona un método de pago válido');
  if (needsVoucher(method, strictVouchers) && !voucherPaths[method]) throw httpError(400, `Adjunta el comprobante del pago con ${method}`);
  let fiseDni = null;
  if (FISE_METHODS.includes(method)) {
    fiseDni = String(input.fise_dni || '').replace(/\D/g, '');
    if (fiseDni.length !== 8) throw httpError(400, 'Ingresa el DNI de 8 dígitos del beneficiario FISE');
  }
  return { method, mixed: null, voucherPath: voucherPaths[method] || null, fiseDni };
};

/**
 * Repartidor activo al que Gerencia/Base atribuye el cobro o el recojo.
 * Su caja recibe el dinero (misma regla que el formulario de pago de Gerencia).
 */
const resolveStaffCollector = async (input, amount, actorId) => {
  const requested = toInt(input.collected_by);
  if (!requested) {
    if (amount > 0) throw httpError(400, 'Selecciona el repartidor que recibió el pago');
    return actorId; // solo envases recibidos en oficina: queda a nombre de quien registra
  }
  const { rows } = await pool.query(`
    SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.id = $1 AND r.code = 'REPARTIDOR' AND u.status = 'active'
  `, [requested]);
  if (!rows[0]) throw httpError(400, 'El repartidor seleccionado no existe o está inactivo');
  return requested;
};

/**
 * Registra cobro y/o devolución de envases en una sola transacción.
 * @param {Object} input  customer_id, request_key, amount, payment_method, mixed_payment_details, fise_dni,
 *                        balloons_returned, bidons_returned, warehouse_id, notes
 *                        (Gerencia/Base además: collected_by, payment_behavior)
 * @param {Object} actor  usuario autenticado (repartidor, o Gerencia/Base con staff = true)
 * @param {Object} voucherPaths  { METODO: '/uploads/...' } comprobantes ya subidos
 * @param {Object} options.staff  Gerencia/Base registran a nombre del repartidor que cobró o recogió
 */
const registerOperation = async (input, actor, voucherPaths = {}, { staff = false } = {}) => {
  const userId = actor.id;
  const customerId = toInt(input.customer_id);
  if (!customerId) throw httpError(400, 'Selecciona un cliente');

  const requestKey = typeof input.request_key === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(input.request_key) ? input.request_key : null;
  const rawAmount = input.amount === '' || input.amount === undefined || input.amount === null ? 0 : Number(input.amount);
  if (!Number.isFinite(rawAmount) || rawAmount < 0) throw httpError(400, 'El monto a cobrar no es válido');
  const amount = round2(rawAmount);
  const balloons = toQty(input.balloons_returned);
  const bidons = toQty(input.bidons_returned);
  if (Number.isNaN(balloons) || Number.isNaN(bidons)) throw httpError(400, 'Las cantidades de envases deben ser números enteros');
  if (amount <= 0 && balloons === 0 && bidons === 0) {
    throw httpError(400, 'No hay nada que registrar: indica un monto a cobrar o envases recibidos');
  }
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 500) || null : null;
  const payment = await validatePayment(input, amount, voucherPaths, { strictVouchers: !staff });
  // Quién cobró / recogió (su caja recibe el dinero). El repartidor siempre es él mismo.
  const collectorId = staff ? await resolveStaffCollector(input, amount, userId) : userId;
  const paymentBehavior = staff && typeof input.payment_behavior === 'string' && input.payment_behavior
    ? input.payment_behavior.toUpperCase()
    : undefined;

  const client = await pool.connect();
  let operationId;
  try {
    await client.query('BEGIN');

    // 1. Bloquear al cliente: serializa operaciones simultáneas sobre el mismo cliente
    const { rows: custRows } = await client.query(`
      SELECT c.id, c.pending_debt::float AS pending_debt, c.status
      FROM customers c WHERE c.id = $1 FOR UPDATE
    `, [customerId]);
    const customer = custRows[0];
    if (!customer || customer.status !== 'active') throw httpError(404, 'Cliente no encontrado o inactivo');

    // 2. Doble toque: si esta misma operación ya se registró, devolver la existente
    if (requestKey) {
      const { rows: dup } = await client.query('SELECT id FROM customer_collection_operations WHERE request_key = $1', [requestKey]);
      if (dup[0]) {
        await client.query('ROLLBACK');
        const existing = await getOperationById(dup[0].id);
        return { ...existing, duplicate: true };
      }
    }

    // 3. Validar contra lo pendiente real (con bloqueo de los préstamos)
    const debtBefore = round2(customer.pending_debt);
    if (amount > debtBefore + 0.009) {
      throw httpError(400, `El monto a cobrar (S/ ${amount.toFixed(2)}) supera la deuda pendiente (S/ ${debtBefore.toFixed(2)})`);
    }
    const { totals } = await containerReturnService.getPendingByType(client, customerId, { lock: true });
    if (balloons > totals.BALON_GAS) {
      throw httpError(400, `No puede recibir ${balloons} balón(es): el cliente debe ${totals.BALON_GAS}`);
    }
    if (bidons > totals.BIDON_AGUA) {
      throw httpError(400, `No puede recibir ${bidons} bidón(es): el cliente debe ${totals.BIDON_AGUA}`);
    }

    // 4. Almacén que recibe los vacíos (el principal si no se indica)
    let warehouseId = null;
    if (balloons + bidons > 0) {
      const requested = toInt(input.warehouse_id);
      const { rows: wh } = await client.query(`
        SELECT id FROM warehouses
        WHERE status = 'active' AND ($1::int IS NULL OR id = $1)
        ORDER BY is_main DESC NULLS LAST, id
        LIMIT 1
      `, [requested]);
      if (!wh[0]) throw httpError(400, requested ? 'El almacén seleccionado no existe o está inactivo' : 'No hay un almacén activo para recibir los envases');
      warehouseId = wh[0].id;
    }

    // 5. Dinero: exige caja abierta (regla única de cobranzas) y respeta asignaciones de cobro
    let cashRegisterId = null;
    let assignmentId = null;
    let otherAssignment = null;
    if (amount > 0) {
      cashRegisterId = await cashRegisterModel.requireOpenRegisterForCollection(
        collectorId,
        client,
        staff ? null : 'Tu caja está cerrada. Ábrela para registrar el cobro (las devoluciones de envases sí puedes registrarlas sin cobrar).'
      );
      const { rows: asg } = await client.query(`
        SELECT a.id, a.assigned_to, u.full_name
        FROM credit_collection_assignments a
        JOIN users u ON u.id = a.assigned_to
        WHERE a.customer_id = $1 AND a.status = 'PENDIENTE'
          AND (a.expires_at IS NULL OR a.expires_at > NOW())
        ORDER BY a.assigned_at DESC
        LIMIT 1
      `, [customerId]);
      if (asg[0] && asg[0].assigned_to !== collectorId) {
        // El repartidor no cobra lo asignado a otro; Gerencia y Base sí pueden hacerlo
        if (!staff) throw httpError(409, `El cobro de este cliente está asignado a ${asg[0].full_name}`);
        otherAssignment = asg[0];
      } else {
        assignmentId = asg[0]?.id || null;
      }
    }

    // 6. Encabezado de la operación
    const { rows: opRows } = await client.query(`
      INSERT INTO customer_collection_operations (
        request_key, customer_id, collected_by, cash_register_id, amount, payment_method,
        mixed_payment_details, voucher_path, fise_dni, debt_before, debt_after,
        balloons_returned, bidons_returned, balloons_before, balloons_after, bidons_before, bidons_after,
        warehouse_id, assignment_id, notes, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13, $13, $14, $14, $15, $16, $17, $18)
      RETURNING id, operation_number
    `, [
      requestKey, customerId, collectorId, cashRegisterId, amount, payment?.method || null,
      payment?.mixed ? JSON.stringify(payment.mixed) : null, payment?.voucherPath || null, payment?.fiseDni || null,
      debtBefore, balloons, bidons, totals.BALON_GAS, totals.BIDON_AGUA, warehouseId, assignmentId, notes, userId
    ]);
    const op = opRows[0];
    operationId = op.id;

    // 7. Cobro: libro de créditos + caja del repartidor (mismas funciones que el resto del sistema)
    let creditTransactionId = null;
    let debtAfter = debtBefore;
    if (amount > 0) {
      let description = `Cobro ${op.operation_number}`;
      if (payment.fiseDni) description += ` | DNI FISE: ${payment.fiseDni}`;
      if (payment.mixed) description += ` | Mixto: ${payment.mixed.map((d) => `${d.method} S/ ${d.amount.toFixed(2)}`).join(', ')}`;
      if (notes) description += ` | ${notes}`;

      const credit = await customerCreditModel.createPayment({
        customer_id: customerId,
        amount,
        payment_method: payment.method,
        voucher_path: payment.voucherPath,
        description,
        collected_by: collectorId,
        user_id: userId,
        payment_behavior: paymentBehavior,
        actor
      }, client);
      creditTransactionId = credit.id;
      debtAfter = round2(credit.new_debt);
      await client.query('UPDATE customer_credit_transactions SET collection_operation_id = $1 WHERE id = $2', [op.id, credit.id]);

      const cashLines = payment.mixed || [{ method: payment.method, amount }];
      for (const line of cashLines) {
        await cashRegisterModel.registerCreditCollection(cashRegisterId, line.method, line.amount, client);
      }

      if (assignmentId) {
        await client.query(`
          UPDATE credit_collection_assignments
          SET status = 'COMPLETADO', collected_amount = $2, collection_transaction_id = $3, notes = $4
          WHERE id = $1
        `, [assignmentId, amount, credit.id, `Operación ${op.operation_number}`]);
      }
      // Gerencia/Base cobró toda la deuda de un cliente asignado a otro repartidor: ya no queda nada que cobrar
      if (otherAssignment && debtAfter <= 0) {
        await client.query(`
          UPDATE credit_collection_assignments
          SET status = 'CANCELADO', notes = $2
          WHERE id = $1 AND status = 'PENDIENTE'
        `, [otherAssignment.id, `Deuda cobrada desde Gerencia/Base (${op.operation_number})`]);
      }
    }

    // 8. Envases: balones y bidones por separado (cada uno con su propio movimiento)
    const returnNote = `Devolución ${op.operation_number}${notes ? ` | ${notes}` : ''}`;
    const returned = {};
    for (const [type, qty] of [['BALON_GAS', balloons], ['BIDON_AGUA', bidons]]) {
      if (qty > 0) {
        returned[type] = await containerReturnService.applyCustomerReturn(client, {
          customerId,
          containerType: type,
          quantity: qty,
          warehouseId,
          returnedBy: collectorId,
          userId,
          notes: returnNote,
          collectionOperationId: op.id
        });
      }
    }

    // 9. Cómo queda el cliente después de la operación
    await client.query(`
      UPDATE customer_collection_operations
      SET credit_transaction_id = $2, debt_after = $3, balloons_after = $4, bidons_after = $5
      WHERE id = $1
    `, [
      op.id, creditTransactionId, debtAfter,
      totals.BALON_GAS - balloons, totals.BIDON_AGUA - bidons
    ]);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    // Dos toques simultáneos: el segundo choca con la clave única y devuelve la operación ya registrada
    if (error.code === '23505' && requestKey && String(error.constraint || '').includes('request_key')) {
      const { rows: dup } = await pool.query('SELECT id FROM customer_collection_operations WHERE request_key = $1', [requestKey]);
      if (dup[0]) return { ...(await getOperationById(dup[0].id)), duplicate: true };
    }
    throw error;
  } finally {
    client.release();
  }

  if (amount > 0) {
    try {
      require('../services/creditRiskService').reevaluateCustomer(customerId);
    } catch (e) {
      console.error('No se pudo reevaluar el riesgo de cobranza:', e.message);
    }
  }
  return getOperationById(operationId);
};

// ============================================================
// Reporte para Gerencia y Base (movimientos reales, por separado)
// ============================================================

const getReport = async (filters = {}) => {
  const from = isValidDate(filters.date_from) ? filters.date_from : null;
  const to = isValidDate(filters.date_to) ? filters.date_to : null;
  const userId = toInt(filters.user_id);
  const type = ['MONEY', 'BALLOONS', 'BIDONS'].includes(filters.type) ? filters.type : 'ALL';
  const page = Math.max(1, parseInt(filters.page, 10) || 1);
  const limit = Math.min(100, Math.max(10, parseInt(filters.limit, 10) || 25));
  const params = [from, to, userId];

  const MONEY_FILTER = `
    t.transaction_type = 'ABONO' AND t.origin IN ('PAGO_TOTAL', 'PAGO_PARCIAL') AND t.status = 'active'
    AND ($1::date IS NULL OR (t.collection_date AT TIME ZONE '${LIMA_TZ}')::date >= $1::date)
    AND ($2::date IS NULL OR (t.collection_date AT TIME ZONE '${LIMA_TZ}')::date <= $2::date)
    AND ($3::int IS NULL OR t.collected_by = $3)
  `;
  const RETURN_FILTER = `
    r.status = 'active' AND l.debt_type = 'NOS_DEBEN'
    AND ($1::date IS NULL OR (r.date_time_registration AT TIME ZONE '${LIMA_TZ}')::date >= $1::date)
    AND ($2::date IS NULL OR (r.date_time_registration AT TIME ZONE '${LIMA_TZ}')::date <= $2::date)
    AND ($3::int IS NULL OR r.returned_by = $3)
  `;

  // Movimientos: cada cobro y cada devolución por tipo de envase son filas independientes
  const MOVEMENTS = `
    SELECT 'MONEY' AS kind, t.collection_date AS moved_at, t.customer_id, t.collected_by AS user_id,
           t.amount::float AS amount, t.payment_method, NULL::int AS quantity,
           t.new_debt::float AS balance_after, op.operation_number, op.balloons_after, op.bidons_after,
           NULL::varchar AS warehouse_name, t.id AS ref_id
    FROM customer_credit_transactions t
    LEFT JOIN customer_collection_operations op ON op.id = t.collection_operation_id
    WHERE ${MONEY_FILTER}
    UNION ALL
    SELECT CASE WHEN l.container_type = 'BALON_GAS' THEN 'BALLOONS' ELSE 'BIDONS' END AS kind,
           r.date_time_registration AS moved_at, r.customer_id, r.returned_by AS user_id,
           NULL::float AS amount, NULL::varchar AS payment_method, SUM(r.quantity_returned)::int AS quantity,
           NULL::float AS balance_after, op.operation_number, op.balloons_after, op.bidons_after,
           w.name AS warehouse_name, MIN(r.id) AS ref_id
    FROM customer_loan_returns r
    JOIN customer_loans l ON l.id = r.customer_loan_id
    LEFT JOIN customer_collection_operations op ON op.id = r.collection_operation_id
    LEFT JOIN warehouses w ON w.id = r.warehouse_id
    WHERE ${RETURN_FILTER}
    GROUP BY l.container_type, r.date_time_registration, r.customer_id, r.returned_by,
             r.collection_operation_id, op.operation_number, op.balloons_after, op.bidons_after, w.name
  `;

  const [money, byMethod, returnsSum, pending, byUser, movements] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS operations, COALESCE(SUM(t.amount), 0)::float AS total,
             COUNT(DISTINCT t.customer_id)::int AS customers
      FROM customer_credit_transactions t WHERE ${MONEY_FILTER}
    `, params),
    pool.query(`
      SELECT COALESCE(md.method, t.payment_method) AS method, SUM(COALESCE(md.amount, t.amount))::float AS total
      FROM customer_credit_transactions t
      LEFT JOIN customer_collection_operations op ON op.id = t.collection_operation_id
      LEFT JOIN LATERAL jsonb_to_recordset(
        CASE WHEN t.payment_method = 'MIXTO' THEN op.mixed_payment_details END
      ) AS md(method text, amount numeric) ON TRUE
      WHERE ${MONEY_FILTER}
      GROUP BY 1 ORDER BY 2 DESC
    `, params),
    pool.query(`
      SELECT l.container_type, COALESCE(SUM(r.quantity_returned), 0)::int AS quantity,
             COUNT(DISTINCT r.customer_id)::int AS customers
      FROM customer_loan_returns r JOIN customer_loans l ON l.id = r.customer_loan_id
      WHERE ${RETURN_FILTER}
      GROUP BY l.container_type
    `, params),
    pool.query(`
      WITH ${PENDING_LOANS_CTE}
      SELECT COALESCE(SUM(c.pending_debt) FILTER (WHERE c.pending_debt > 0), 0)::float AS debt,
             COUNT(*) FILTER (WHERE c.pending_debt > 0)::int AS debt_customers,
             COALESCE(SUM(pl.balloons), 0)::int AS balloons,
             COUNT(*) FILTER (WHERE pl.balloons > 0)::int AS balloon_customers,
             COALESCE(SUM(pl.bidons), 0)::int AS bidons,
             COUNT(*) FILTER (WHERE pl.bidons > 0)::int AS bidon_customers
      FROM customers c
      LEFT JOIN pending_loans pl ON pl.customer_id = c.id
      WHERE c.status = 'active'
    `),
    pool.query(`
      SELECT m.user_id, u.full_name AS user_name,
             COUNT(*) FILTER (WHERE m.kind = 'MONEY')::int AS collections,
             COALESCE(SUM(m.amount), 0)::float AS amount,
             COALESCE(SUM(m.quantity) FILTER (WHERE m.kind = 'BALLOONS'), 0)::int AS balloons,
             COALESCE(SUM(m.quantity) FILTER (WHERE m.kind = 'BIDONS'), 0)::int AS bidons,
             COUNT(DISTINCT m.customer_id)::int AS customers,
             MAX(m.moved_at) AS last_movement_at
      FROM (${MOVEMENTS}) m
      LEFT JOIN users u ON u.id = m.user_id
      GROUP BY m.user_id, u.full_name
      ORDER BY amount DESC, balloons DESC
    `, params),
    pool.query(`
      SELECT m.*, COUNT(*) OVER()::int AS total_rows,
             cu.full_name AS customer_name, c.address AS customer_address, c.district AS customer_district,
             us.full_name AS user_name
      FROM (${MOVEMENTS}) m
      JOIN customers c ON c.id = m.customer_id
      JOIN users cu ON cu.id = c.user_id
      LEFT JOIN users us ON us.id = m.user_id
      WHERE ($4::text = 'ALL' OR m.kind = $4::text)
      ORDER BY m.moved_at DESC, m.ref_id DESC
      LIMIT $5 OFFSET $6
    `, [...params, type, limit, (page - 1) * limit])
  ]);

  const returns = { BALON_GAS: { quantity: 0, customers: 0 }, BIDON_AGUA: { quantity: 0, customers: 0 } };
  returnsSum.rows.forEach((r) => { returns[r.container_type] = { quantity: r.quantity, customers: r.customers }; });
  const total = movements.rows[0]?.total_rows || 0;

  return {
    filters: { date_from: from, date_to: to, user_id: userId, type },
    money: { ...money.rows[0], by_method: byMethod.rows },
    returns,
    pending: pending.rows[0],
    by_user: byUser.rows,
    movements: movements.rows.map(({ total_rows, ...row }) => row),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
  };
};

module.exports = {
  COLLECTION_CUSTOMER_HAYSTACK_SQL,
  PENDING_LOANS_CTE,
  getAllowedMethods,
  legacyOriginLabel,
  listCustomers,
  getCustomerForCollection,
  listMyOperations,
  registerOperation,
  getOperationById,
  getReport
};
