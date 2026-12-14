const pool = require('../config/db');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

// ============================================================
// PAGOS DESDE LA APP DEL CLIENTE
//
// Flujo del cliente:  elige método (PENDIENTE) → paga en su celular y envía la
// captura y/o N° de operación (EN_VERIFICACION).
// Flujo de Gerencia:  verifica en la cuenta de Aló Ganagas que el dinero
// ingresó → PAGADO; si algo no cuadra → OBSERVADO (el cliente corrige y
// reenvía) o ANULADO.
//
// REGLA: una captura NO confirma un pago. Solo el GERENTE lo confirma,
// declarando expresamente que verificó el ingreso real del dinero.
//
// Integración con la entrega (orderModel.deliver): un pago PAGADO se aplica al
// confirmar la entrega (el repartidor no cobra) y se registra en su caja con el
// método del pago; uno EN_VERIFICACION bloquea la entrega hasta que Gerencia
// lo resuelva; uno PENDIENTE (nunca enviado) se anula porque se cobró en la puerta.
//
// Orden de bloqueo en TODAS las transacciones: primero la fila del pedido
// (orders FOR UPDATE) y luego la del pago, igual que en la entrega.
// ============================================================

const APP_METHODS = ['YAPE', 'PLIN', 'TRANSFERENCIA'];
const DISPLAY_METHODS = [...APP_METHODS, 'VALE_FISE'];
const STATUSES = ['PENDIENTE', 'EN_VERIFICACION', 'PAGADO', 'OBSERVADO', 'ANULADO'];
const PAYABLE_ORDER_STATUSES = ['PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO'];

const METHOD_LABELS = {
  YAPE: 'Yape',
  PLIN: 'Plin',
  TRANSFERENCIA: 'Transferencia bancaria',
  VALE_FISE: 'Vale FISE'
};

const STATUS_LABELS = {
  PENDIENTE: 'Pendiente',
  EN_VERIFICACION: 'En verificación',
  PAGADO: 'Pagado',
  OBSERVADO: 'Observado',
  ANULADO: 'Anulado'
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const round2 = (value) => Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;
const paymentCode = (id) => `PA-${String(id).padStart(6, '0')}`;
const methodLabel = (method) => METHOD_LABELS[method] || method;
const money = (value) => `S/ ${round2(value).toFixed(2)}`;

const cleanText = (value, max) => {
  if (value === undefined || value === null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

/** N° de operación: mayúsculas, solo letras, dígitos y guiones */
const cleanOperation = (value) => {
  const text = cleanText(value, 60);
  if (!text) return null;
  const normalized = text.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
  return normalized || null;
};

const parsePositiveInt = (value) => {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const logEvent = async (db, paymentId, action, fromStatus, toStatus, note, details, userId) => {
  await db.query(`
    INSERT INTO app_payment_events (app_payment_id, action, from_status, to_status, note, details, user_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
  `, [paymentId, action, fromStatus, toStatus, note || null, details ? JSON.stringify(details) : null, userId || null]);
};

// ------------------------------------------------------------
// Configuración (GERENTE)
// ------------------------------------------------------------

const getSettings = async (db = pool) => {
  const result = await db.query('SELECT enabled, updated_at FROM app_payment_settings WHERE id = 1');
  return {
    enabled: Boolean(result.rows[0]?.enabled),
    updated_at: result.rows[0]?.updated_at || null
  };
};

const setEnabled = async (enabled, userId) => {
  await pool.query(`
    INSERT INTO app_payment_settings (id, enabled, updated_at, user_id_modification)
    VALUES (1, $1, NOW(), $2)
    ON CONFLICT (id) DO UPDATE
      SET enabled = EXCLUDED.enabled, updated_at = NOW(), user_id_modification = EXCLUDED.user_id_modification
  `, [Boolean(enabled), userId || null]);
  return getSettings();
};

/** Datos de cobro de un método y qué le falta para mostrarse en la App */
const describeMethod = (row) => {
  const type = row.method_type;
  const isWallet = type === 'YAPE' || type === 'PLIN';
  const isTransfer = type === 'TRANSFERENCIA';
  const wallet = isWallet && row.wallet ? row.wallet : null;
  const bankAccounts = isTransfer && Array.isArray(row.bank_accounts) ? row.bank_accounts : [];
  const appSupported = APP_METHODS.includes(type);

  const missing = [];
  const warnings = [];
  if (isWallet) {
    if (!wallet?.phone_number) missing.push('número de celular');
    if (!wallet?.holder_name) missing.push('nombre del titular');
    if (!wallet?.qr_image_path) warnings.push('Sin código QR: el cliente solo verá el número.');
  }
  if (isTransfer && bankAccounts.length === 0) missing.push('al menos una cuenta bancaria');

  return {
    id: row.id,
    method_type: type,
    label: methodLabel(type),
    display_order: row.display_order,
    is_active: Boolean(row.is_active),
    app_enabled: appSupported && Boolean(row.app_enabled),
    app_supported: appSupported,
    wallet,
    bank_accounts: bankAccounts,
    ready: appSupported && missing.length === 0,
    missing,
    warnings
  };
};

const loadMethods = async (db = pool) => {
  const result = await db.query(`
    SELECT
      pmc.id, pmc.method_type, pmc.is_active, pmc.app_enabled, pmc.display_order,
      (
        SELECT json_build_object(
          'phone_number', NULLIF(TRIM(mwc.phone_number), ''),
          'holder_name', NULLIF(TRIM(mwc.holder_name), ''),
          'qr_image_path', mwc.qr_image_path
        )
        FROM mobile_wallet_configs mwc
        WHERE mwc.payment_method_config_id = pmc.id AND mwc.status = 'active'
        ORDER BY mwc.id
        LIMIT 1
      ) AS wallet,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', ba.id,
          'bank_name', ba.bank_name,
          'account_type', ba.account_type,
          'account_number', ba.account_number,
          'cci_number', ba.cci_number,
          'holder_name', ba.holder_name
        ) ORDER BY ba.display_order, ba.id)
        FROM bank_accounts ba
        WHERE ba.payment_method_config_id = pmc.id AND ba.status = 'active'
      ), '[]'::json) AS bank_accounts
    FROM payment_method_configs pmc
    WHERE pmc.status = 'active' AND pmc.method_type = ANY($1::text[])
    ORDER BY pmc.display_order, pmc.id
  `, [DISPLAY_METHODS]);
  return result.rows.map(describeMethod);
};

/** Vista del GERENTE: interruptor general + cada método con su estado para la App */
const getAdminSettings = async () => {
  const [settings, methods] = await Promise.all([getSettings(), loadMethods()]);
  const withAvailability = methods.map(m => ({
    ...m,
    available: settings.enabled && m.is_active && m.app_enabled && m.ready
  }));
  return {
    ...settings,
    methods: withAvailability,
    client_visible: settings.enabled && withAvailability.some(m => m.available)
  };
};

const setMethodAppEnabled = async (configId, enabled, userId) => {
  const current = await pool.query(
    "SELECT method_type FROM payment_method_configs WHERE id = $1 AND status = 'active'",
    [configId]
  );
  const method = current.rows[0]?.method_type;
  if (!method) throw httpError(404, 'Método de pago no encontrado');
  if (!APP_METHODS.includes(method)) {
    // Vale FISE (u otro) no se paga desde la App
    throw httpError(400, `${methodLabel(method)} solo se acepta de forma presencial, al recibir el pedido.`);
  }

  const result = await pool.query(`
    UPDATE payment_method_configs
    SET app_enabled = $2, user_id_modification = $3, date_time_modification = NOW()
    WHERE id = $1
    RETURNING id, method_type, app_enabled
  `, [configId, Boolean(enabled), userId || null]);
  return result.rows[0];
};

// ------------------------------------------------------------
// Cliente
// ------------------------------------------------------------

/** Métodos que el cliente puede usar ahora (sin datos internos como DNI del titular) */
const getClientOptions = async (db = pool) => {
  const [settings, methods] = await Promise.all([getSettings(db), loadMethods(db)]);
  const available = settings.enabled
    ? methods.filter(m => m.app_supported && m.is_active && m.app_enabled && m.ready)
    : [];
  return {
    enabled: available.length > 0,
    methods: available.map(m => ({
      id: m.id,
      method_type: m.method_type,
      label: m.label,
      wallet: m.wallet,
      bank_accounts: m.bank_accounts
    }))
  };
};

const getCustomerIdByUser = async (userId) => {
  const result = await pool.query(
    "SELECT id FROM customers WHERE user_id = $1 AND status = 'active'",
    [userId]
  );
  return result.rows[0]?.id || null;
};

const ORDER_FIELDS = `
  o.id, o.order_number, o.order_status, o.total, o.is_credit, o.payment_method,
  o.customer_id, o.deliverer_id
`;

/** ¿Se puede pagar este pedido desde la App? */
const evaluatePayable = (order) => {
  if (!order) return { payable: false, reason: 'Pedido no encontrado.' };
  if (order.order_status === 'ENTREGADO') return { payable: false, reason: 'Este pedido ya fue entregado.' };
  if (order.order_status === 'CANCELADO') return { payable: false, reason: 'Este pedido fue cancelado.' };
  if (!PAYABLE_ORDER_STATUSES.includes(order.order_status)) {
    return { payable: false, reason: 'Este pedido no admite pagos desde la App.' };
  }
  if (order.is_credit || order.payment_method === 'CREDITO') {
    return { payable: false, reason: 'Este pedido es a crédito. Para pagarlo, comunícate con nosotros.' };
  }
  if (round2(order.total) <= 0) return { payable: false, reason: 'Este pedido no tiene monto por pagar.' };
  return { payable: true, reason: null };
};

/** Lo que ve el cliente de su pago */
const toClientPayment = (row) => {
  if (!row) return null;
  return {
    id: row.id,
    code: paymentCode(row.id),
    order_id: row.order_id,
    status: row.status,
    status_label: STATUS_LABELS[row.status] || row.status,
    payment_method: row.payment_method,
    method_label: methodLabel(row.payment_method),
    amount: round2(row.amount),
    bank_account_id: row.bank_account_id,
    destination: row.destination,
    operation_number: row.operation_number,
    payer_name: row.payer_name,
    customer_note: row.customer_note,
    voucher_path: row.voucher_path,
    submitted_at: row.submitted_at,
    verified_at: row.verified_at,
    // El motivo solo se muestra cuando el cliente debe corregir algo
    review_note: ['OBSERVADO', 'ANULADO'].includes(row.status) ? row.review_note : null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
};

const getOpenPayment = async (db, orderId, { lock = false } = {}) => {
  const result = await db.query(`
    SELECT * FROM app_payments
    WHERE order_id = $1 AND status <> 'ANULADO'
    ORDER BY id DESC
    LIMIT 1
    ${lock ? 'FOR UPDATE' : ''}
  `, [orderId]);
  return result.rows[0] || null;
};

/** Pantalla "Pagar mi pedido": pedido, pago actual y métodos disponibles */
const getClientOrderPayment = async (orderId, customerId) => {
  const orderResult = await pool.query(
    `SELECT ${ORDER_FIELDS} FROM orders o WHERE o.id = $1 AND o.customer_id = $2 AND o.status <> 0`,
    [orderId, customerId]
  );
  const order = orderResult.rows[0];
  if (!order) throw httpError(404, 'Pedido no encontrado');

  const [payment, options] = await Promise.all([getOpenPayment(pool, order.id), getClientOptions()]);
  const { payable, reason } = evaluatePayable(order);
  const editable = !payment || ['PENDIENTE', 'OBSERVADO'].includes(payment.status);

  let blockReason = null;
  if (!payable) blockReason = reason;
  else if (!options.enabled && editable) blockReason = 'El pago desde la App no está disponible por ahora. Puedes pagar al recibir tu pedido.';

  return {
    order: {
      id: order.id,
      order_number: order.order_number,
      order_status: order.order_status,
      total: round2(order.total),
      payment_method: order.payment_method
    },
    payment: toClientPayment(payment),
    options,
    can_pay: payable && editable && (options.enabled || payment?.status === 'OBSERVADO'),
    block_reason: blockReason
  };
};

const normalizeMethod = (value) => {
  const method = String(value || '').toUpperCase();
  if (!APP_METHODS.includes(method)) throw httpError(400, 'Elige Yape, Plin o transferencia bancaria.');
  return method;
};

/** Bloquea el pedido del cliente y verifica que se pueda pagar desde la App */
const lockPayableOrder = async (client, orderId, customerId) => {
  const orderResult = await client.query(
    `SELECT ${ORDER_FIELDS} FROM orders o WHERE o.id = $1 AND o.customer_id = $2 AND o.status <> 0 FOR UPDATE`,
    [orderId, customerId]
  );
  const order = orderResult.rows[0];
  if (!order) throw httpError(404, 'Pedido no encontrado');
  const { payable, reason } = evaluatePayable(order);
  if (!payable) throw httpError(400, reason);
  return order;
};

const statusConflict = (status) => httpError(409, status === 'EN_VERIFICACION'
  ? 'Tu pago ya fue enviado y está en verificación.'
  : status === 'PAGADO' ? 'Este pedido ya está pagado.' : 'Este pago fue anulado. Vuelve a iniciar el pago.');

/**
 * Crea el pago PENDIENTE del pedido o cambia el método del pago abierto.
 * Requiere el pedido bloqueado (FOR UPDATE) en la misma transacción.
 */
const upsertOpenPayment = async (client, order, customerId, method, userId) => {
  const existing = await getOpenPayment(client, order.id, { lock: true });
  if (existing && !['PENDIENTE', 'OBSERVADO'].includes(existing.status)) throw statusConflict(existing.status);

  const options = await getClientOptions(client);
  const option = options.methods.find(m => m.method_type === method);
  if (!option) {
    // Un pago observado se puede corregir con su mismo método aunque Gerencia lo haya apagado después
    if (existing?.status === 'OBSERVADO' && existing.payment_method === method) return existing;
    throw httpError(400, `${methodLabel(method)} no está disponible para pagar desde la App.`);
  }

  const destination = method === 'TRANSFERENCIA'
    ? { bank_accounts: option.bank_accounts }
    : { ...option.wallet };
  const amount = round2(order.total);

  if (existing) {
    const methodChanged = existing.payment_method !== method;
    const updated = await client.query(`
      UPDATE app_payments
      SET payment_method = $2,
          destination = $3,
          amount = $4,
          bank_account_id = CASE WHEN $5 THEN NULL ELSE bank_account_id END,
          updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `, [existing.id, method, JSON.stringify(destination), amount, methodChanged]);
    const row = updated.rows[0];
    if (methodChanged) {
      await logEvent(client, row.id, 'METODO', existing.status, existing.status,
        `Cambió el método: ${methodLabel(existing.payment_method)} → ${methodLabel(method)}`,
        { from_method: existing.payment_method, to_method: method }, userId);
    }
    return row;
  }

  const inserted = await client.query(`
    INSERT INTO app_payments (order_id, customer_id, payment_method, amount, status, destination, user_id_register)
    VALUES ($1, $2, $3, $4, 'PENDIENTE', $5, $6)
    RETURNING *
  `, [order.id, customerId, method, amount, JSON.stringify(destination), userId || null]);
  const row = inserted.rows[0];
  await logEvent(client, row.id, 'CREADO', null, 'PENDIENTE',
    `Eligió pagar con ${methodLabel(method)}`, { amount }, userId);
  return row;
};

/**
 * Pasa el pago a EN_VERIFICACION con la captura y/o el N° de operación.
 * Requiere el pedido y el pago bloqueados en la misma transacción.
 */
const markSubmitted = async (client, order, payment, data, userId) => {
  if (!['PENDIENTE', 'OBSERVADO'].includes(payment.status)) throw statusConflict(payment.status);

  const { payable, reason } = evaluatePayable(order);
  if (!payable) throw httpError(400, reason);

  const operation = cleanOperation(data.operation_number);
  const newVoucher = data.voucher_path || null;
  const voucherPath = newVoucher || payment.voucher_path;
  if (!voucherPath && !operation) {
    throw httpError(400, 'Adjunta la captura de tu pago o escribe el número de operación.');
  }

  let destination = payment.destination;
  let bankAccountId = payment.bank_account_id;

  if (payment.payment_method === 'TRANSFERENCIA') {
    const accounts = await client.query(`
      SELECT ba.id, ba.bank_name, ba.account_type, ba.account_number, ba.cci_number, ba.holder_name
      FROM bank_accounts ba
      JOIN payment_method_configs pmc ON pmc.id = ba.payment_method_config_id
      WHERE pmc.method_type = 'TRANSFERENCIA' AND pmc.status = 'active' AND ba.status = 'active'
      ORDER BY ba.display_order, ba.id
    `);
    const requested = parsePositiveInt(data.bank_account_id);
    let account = null;
    if (requested) {
      account = accounts.rows.find(a => a.id === requested);
      if (!account) throw httpError(400, 'La cuenta elegida ya no está disponible. Elige otra.');
    } else if (accounts.rows.length === 1) {
      [account] = accounts.rows;
    } else {
      account = accounts.rows.find(a => a.id === payment.bank_account_id) || null;
    }
    if (!account) throw httpError(400, 'Indica a qué cuenta transferiste.');
    destination = { bank_account: account };
    bankAccountId = account.id;
  }

  const previousStatus = payment.status;
  const updated = await client.query(`
    UPDATE app_payments
    SET status = 'EN_VERIFICACION',
        operation_number = $2,
        payer_name = $3,
        customer_note = $4,
        voucher_path = $5,
        voucher_sha256 = CASE WHEN $6::text IS NOT NULL THEN $6::text ELSE voucher_sha256 END,
        bank_account_id = $7,
        destination = $8,
        amount = $9,
        review_note = NULL,
        submitted_at = NOW(),
        submit_count = submit_count + 1,
        updated_at = NOW()
    WHERE id = $1
    RETURNING *
  `, [
    payment.id,
    operation,
    cleanText(data.payer_name, 120),
    cleanText(data.customer_note, 300),
    voucherPath,
    newVoucher ? (data.voucher_sha256 || null) : null,
    bankAccountId,
    destination ? JSON.stringify(destination) : null,
    round2(order.total)
  ]);
  const row = updated.rows[0];

  await logEvent(client, row.id, previousStatus === 'OBSERVADO' ? 'REENVIADO' : 'ENVIADO',
    previousStatus, 'EN_VERIFICACION',
    previousStatus === 'OBSERVADO' ? 'El cliente corrigió y reenvió su pago' : 'El cliente envió su pago para verificación',
    { operation_number: operation, new_voucher: Boolean(newVoucher) }, userId);

  return { row, previousStatus };
};

/** El cliente elige el método → pago PENDIENTE (o actualiza el método) */
const startPayment = async (orderId, customerId, { payment_method }, userId) => {
  const method = normalizeMethod(payment_method);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await lockPayableOrder(client, orderId, customerId);
    const row = await upsertOpenPayment(client, order, customerId, method, userId);
    await client.query('COMMIT');
    return toClientPayment(row);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw httpError(409, 'Ya hay un pago en curso para este pedido. Actualiza la pantalla.');
    throw error;
  } finally {
    client.release();
  }
};

/** Validación rápida (sin bloqueo) antes de subir el comprobante a S3 */
const assertSubmittable = async (paymentId, customerId) => {
  const result = await pool.query(`
    SELECT p.status, o.order_status, o.is_credit, o.payment_method, o.total
    FROM app_payments p
    JOIN orders o ON o.id = p.order_id
    WHERE p.id = $1 AND p.customer_id = $2
  `, [paymentId, customerId]);
  const row = result.rows[0];
  if (!row) throw httpError(404, 'Pago no encontrado');
  if (!['PENDIENTE', 'OBSERVADO'].includes(row.status)) {
    throw httpError(409, row.status === 'EN_VERIFICACION'
      ? 'Tu pago ya fue enviado y está en verificación.'
      : row.status === 'PAGADO' ? 'Este pago ya fue confirmado.' : 'Este pago fue anulado. Vuelve a iniciar el pago.');
  }
  const { payable, reason } = evaluatePayable(row);
  if (!payable) throw httpError(400, reason);
};

/** Envía un pago ya iniciado (captura y/o N° de operación) → EN_VERIFICACION */
const submitPayment = async (paymentId, customerId, data, userId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const pre = await client.query(
      'SELECT order_id FROM app_payments WHERE id = $1 AND customer_id = $2',
      [paymentId, customerId]
    );
    if (!pre.rows[0]) throw httpError(404, 'Pago no encontrado');

    const orderResult = await client.query(
      `SELECT ${ORDER_FIELDS} FROM orders o WHERE o.id = $1 FOR UPDATE`,
      [pre.rows[0].order_id]
    );
    const order = orderResult.rows[0];
    const paymentResult = await client.query('SELECT * FROM app_payments WHERE id = $1 FOR UPDATE', [paymentId]);
    const payment = paymentResult.rows[0];
    if (payment.status === 'PAGADO') throw httpError(409, 'Este pago ya fue confirmado.');

    const { row, previousStatus } = await markSubmitted(client, order, payment, data, userId);
    await client.query('COMMIT');
    return { payment: toClientPayment(row), order, previousStatus };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** Validación rápida (sin bloqueo) de "pagar ahora", antes de subir el comprobante a S3 */
const assertCanPayNow = async (orderId, customerId, paymentMethod, bankAccountId = null) => {
  const method = normalizeMethod(paymentMethod);
  const orderResult = await pool.query(
    `SELECT ${ORDER_FIELDS} FROM orders o WHERE o.id = $1 AND o.customer_id = $2 AND o.status <> 0`,
    [orderId, customerId]
  );
  const order = orderResult.rows[0];
  if (!order) throw httpError(404, 'Pedido no encontrado');
  const { payable, reason } = evaluatePayable(order);
  if (!payable) throw httpError(400, reason);

  const [existing, options] = await Promise.all([getOpenPayment(pool, order.id), getClientOptions()]);
  if (existing && !['PENDIENTE', 'OBSERVADO'].includes(existing.status)) throw statusConflict(existing.status);
  const sameObserved = existing?.status === 'OBSERVADO' && existing.payment_method === method;
  const option = options.methods.find(m => m.method_type === method);
  if (!sameObserved && !option) {
    throw httpError(400, `${methodLabel(method)} no está disponible para pagar desde la App.`);
  }

  // Transferencia con varias cuentas: debe indicar a cuál transfirió
  if (method === 'TRANSFERENCIA' && option) {
    const accounts = option.bank_accounts || [];
    const requested = parsePositiveInt(bankAccountId);
    if (requested && !accounts.some(a => Number(a.id) === requested)) {
      throw httpError(400, 'La cuenta elegida ya no está disponible. Elige otra.');
    }
    const previous = sameObserved && accounts.some(a => Number(a.id) === Number(existing.bank_account_id));
    if (!requested && accounts.length > 1 && !previous) throw httpError(400, 'Indica a qué cuenta transferiste.');
  }
  return method;
};

/**
 * "Pagar ahora" en un solo paso (al hacer el pedido o desde "Pagar mi pedido"):
 * método elegido + captura y/o N° de operación → EN_VERIFICACION, todo en una transacción.
 */
const payNow = async (orderId, customerId, data, userId) => {
  const method = normalizeMethod(data.payment_method);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await lockPayableOrder(client, orderId, customerId);
    const payment = await upsertOpenPayment(client, order, customerId, method, userId);
    const { row, previousStatus } = await markSubmitted(client, order, payment, data, userId);
    await client.query('COMMIT');
    return { payment: toClientPayment(row), order, previousStatus };
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw httpError(409, 'Ya hay un pago en curso para este pedido. Actualiza la pantalla.');
    throw error;
  } finally {
    client.release();
  }
};

/** El cliente desiste antes de enviar (pagará al recibir el pedido) */
const cancelByClient = async (paymentId, customerId, userId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pre = await client.query(
      'SELECT order_id FROM app_payments WHERE id = $1 AND customer_id = $2',
      [paymentId, customerId]
    );
    if (!pre.rows[0]) throw httpError(404, 'Pago no encontrado');
    await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [pre.rows[0].order_id]);
    const paymentResult = await client.query('SELECT * FROM app_payments WHERE id = $1 FOR UPDATE', [paymentId]);
    const payment = paymentResult.rows[0];
    if (payment.status !== 'PENDIENTE') {
      throw httpError(409, 'Solo puedes cancelar un pago que aún no enviaste. Si ya pagaste, espera la verificación o contáctanos.');
    }
    const updated = await client.query(`
      UPDATE app_payments
      SET status = 'ANULADO', review_note = 'Cancelado por el cliente', updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `, [payment.id]);
    await logEvent(client, payment.id, 'ANULADO', 'PENDIENTE', 'ANULADO', 'El cliente canceló el pago desde la App', null, userId);
    await client.query('COMMIT');
    return toClientPayment(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Registro de pagos (GERENTE)
// ------------------------------------------------------------

const REGISTRY_FROM = `
  FROM app_payments p
  JOIN orders o ON o.id = p.order_id
  JOIN customers c ON c.id = p.customer_id
  JOIN users cu ON cu.id = c.user_id
  LEFT JOIN users du ON du.id = o.deliverer_id
  LEFT JOIN users vu ON vu.id = p.verified_by
`;

// Pago que sigue abierto aunque el pedido ya no se cobrará por la App:
// pedido cancelado con pago enviado/confirmado, o pago observado de un pedido
// que se entregó (y se cobró en la puerta) o se canceló. Gerencia debe revisar
// si el dinero ingresó para devolverlo y luego anular el pago.
const NEEDS_REFUND_SQL = `(
  (p.status IN ('PAGADO', 'EN_VERIFICACION') AND o.order_status = 'CANCELADO')
  OR (p.status = 'OBSERVADO' AND o.order_status IN ('ENTREGADO', 'CANCELADO'))
)`;

const OPERATION_EXPR = (alias) => `upper(COALESCE(${alias}.verified_operation_number, ${alias}.operation_number))`;

const REGISTRY_COLUMNS = `
  p.id, p.order_id, p.customer_id, p.payment_method, p.amount, p.status,
  p.operation_number, p.verified_operation_number, p.payer_name, p.customer_note,
  p.voucher_path, p.destination, p.bank_account_id, p.submitted_at, p.submit_count,
  p.verified_at, p.review_note, p.applied_at, p.created_at, p.updated_at,
  o.order_number, o.order_status, o.total AS order_total, o.scheduled_at,
  o.delivery_address, o.delivery_datetime,
  cu.full_name AS customer_name, cu.phone AS customer_phone,
  c.address AS customer_address, c.district AS customer_district,
  du.full_name AS deliverer_name,
  vu.full_name AS verified_by_name,
  EXISTS (
    SELECT 1 FROM app_payments x
    WHERE x.id <> p.id AND x.status <> 'ANULADO'
      AND ${OPERATION_EXPR('x')} = ${OPERATION_EXPR('p')}
  ) AS duplicate_operation,
  EXISTS (
    SELECT 1 FROM app_payments x
    WHERE x.id <> p.id AND x.status <> 'ANULADO'
      AND p.voucher_sha256 IS NOT NULL AND x.voucher_sha256 = p.voucher_sha256
  ) AS duplicate_voucher,
  ${NEEDS_REFUND_SQL} AS needs_refund
`;

const toAdminRow = (row) => ({
  ...row,
  code: paymentCode(row.id),
  amount: round2(row.amount),
  order_total: round2(row.order_total),
  status_label: STATUS_LABELS[row.status] || row.status,
  method_label: methodLabel(row.payment_method),
  amount_mismatch: round2(row.amount) !== round2(row.order_total)
});

const buildRegistryFilters = (filters = {}, { includeStatus = true } = {}) => {
  const where = [];
  const params = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (includeStatus && filters.status) {
    if (filters.status === 'POR_ATENDER') {
      where.push("p.status IN ('EN_VERIFICACION', 'OBSERVADO')");
    } else if (STATUSES.includes(filters.status)) {
      where.push(`p.status = ${add(filters.status)}`);
    }
  }
  if (filters.payment_method && APP_METHODS.includes(filters.payment_method)) {
    where.push(`p.payment_method = ${add(filters.payment_method)}`);
  }
  const customerId = parsePositiveInt(filters.customer_id);
  if (customerId) where.push(`p.customer_id = ${add(customerId)}`);
  const orderId = parsePositiveInt(filters.order_id);
  if (orderId) where.push(`p.order_id = ${add(orderId)}`);
  if (filters.date_from && DATE_RE.test(filters.date_from)) {
    where.push(`(p.created_at AT TIME ZONE 'America/Lima')::date >= ${add(filters.date_from)}::date`);
  }
  if (filters.date_to && DATE_RE.test(filters.date_to)) {
    where.push(`(p.created_at AT TIME ZONE 'America/Lima')::date <= ${add(filters.date_to)}::date`);
  }
  if (filters.search) {
    const haystack = searchHaystackSql(
      'o.order_number',
      'p.operation_number',
      'p.verified_operation_number',
      'p.payer_name',
      customerSearchColumns('cu', 'c')
    );
    searchConditions(String(filters.search), add, haystack).forEach(condition => where.push(condition));
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
    add
  };
};

const list = async (filters = {}) => {
  const page = Math.max(parsePositiveInt(filters.page) || 1, 1);
  const limit = Math.min(parsePositiveInt(filters.limit) || 15, 100);
  const { whereSql, params, add } = buildRegistryFilters(filters);

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total ${REGISTRY_FROM} ${whereSql}`, params);
  const total = countResult.rows[0].total;

  const limitPh = add(limit);
  const offsetPh = add((page - 1) * limit);
  const result = await pool.query(`
    SELECT ${REGISTRY_COLUMNS}
    ${REGISTRY_FROM}
    ${whereSql}
    ORDER BY
      CASE p.status WHEN 'EN_VERIFICACION' THEN 0 WHEN 'OBSERVADO' THEN 1 WHEN 'PENDIENTE' THEN 2 ELSE 3 END,
      COALESCE(p.submitted_at, p.created_at) DESC,
      p.id DESC
    LIMIT ${limitPh} OFFSET ${offsetPh}
  `, params);

  return {
    data: result.rows.map(toAdminRow),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
};

const stats = async (filters = {}) => {
  const { whereSql, params } = buildRegistryFilters(filters, { includeStatus: false });
  const result = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE p.status = 'PENDIENTE')::int AS pendiente_count,
      COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'PENDIENTE'), 0) AS pendiente_amount,
      COUNT(*) FILTER (WHERE p.status = 'EN_VERIFICACION')::int AS en_verificacion_count,
      COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'EN_VERIFICACION'), 0) AS en_verificacion_amount,
      COUNT(*) FILTER (WHERE p.status = 'PAGADO')::int AS pagado_count,
      COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'PAGADO'), 0) AS pagado_amount,
      COUNT(*) FILTER (WHERE p.status = 'OBSERVADO')::int AS observado_count,
      COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'OBSERVADO'), 0) AS observado_amount,
      COUNT(*) FILTER (WHERE p.status = 'ANULADO')::int AS anulado_count,
      COUNT(*) FILTER (WHERE ${NEEDS_REFUND_SQL})::int AS needs_refund_count
    ${REGISTRY_FROM}
    ${whereSql}
  `, params);
  const r = result.rows[0];
  const pair = (prefix) => ({ count: r[`${prefix}_count`], amount: round2(r[`${prefix}_amount`]) });
  return {
    PENDIENTE: pair('pendiente'),
    EN_VERIFICACION: pair('en_verificacion'),
    PAGADO: pair('pagado'),
    OBSERVADO: pair('observado'),
    ANULADO: { count: r.anulado_count },
    needs_refund_count: r.needs_refund_count
  };
};

/** Pagos por verificar (para el contador del menú / pestaña) */
const countPendingReview = async () => {
  const result = await pool.query("SELECT COUNT(*)::int AS total FROM app_payments WHERE status = 'EN_VERIFICACION'");
  return result.rows[0].total;
};

const getById = async (id) => {
  const result = await pool.query(`
    SELECT ${REGISTRY_COLUMNS},
      p.voucher_sha256,
      o.payment_method AS order_payment_method, o.is_credit,
      cu.email AS customer_email, c.dni AS customer_dni
    ${REGISTRY_FROM}
    WHERE p.id = $1
  `, [id]);
  const row = result.rows[0];
  if (!row) throw httpError(404, 'Pago no encontrado');

  const [events, duplicates] = await Promise.all([
    pool.query(`
      SELECT e.id, e.action, e.from_status, e.to_status, e.note, e.details, e.created_at,
             u.full_name AS user_name, r.code AS user_role
      FROM app_payment_events e
      LEFT JOIN users u ON u.id = e.user_id
      LEFT JOIN roles r ON r.id = u.role_id
      WHERE e.app_payment_id = $1
      ORDER BY e.created_at, e.id
    `, [id]),
    pool.query(`
      SELECT x.id, x.status, x.amount, ox.order_number, ux.full_name AS customer_name,
             (${OPERATION_EXPR('x')} = ${OPERATION_EXPR('p')}) AS same_operation,
             (p.voucher_sha256 IS NOT NULL AND x.voucher_sha256 = p.voucher_sha256) AS same_voucher
      FROM app_payments p
      JOIN app_payments x ON x.id <> p.id AND x.status <> 'ANULADO'
      JOIN orders ox ON ox.id = x.order_id
      JOIN customers cx ON cx.id = x.customer_id
      JOIN users ux ON ux.id = cx.user_id
      WHERE p.id = $1
        AND (
          ${OPERATION_EXPR('x')} = ${OPERATION_EXPR('p')}
          OR (p.voucher_sha256 IS NOT NULL AND x.voucher_sha256 = p.voucher_sha256)
        )
      ORDER BY x.id DESC
      LIMIT 10
    `, [id])
  ]);

  const { voucher_sha256: _hash, ...rest } = row;
  return {
    ...toAdminRow(rest),
    events: events.rows,
    duplicates: duplicates.rows.map(d => ({
      ...d,
      code: paymentCode(d.id),
      amount: round2(d.amount),
      status_label: STATUS_LABELS[d.status] || d.status
    }))
  };
};

/** Bloquea pedido y pago (en ese orden) para revisarlos */
const lockForReview = async (client, id) => {
  const pre = await client.query('SELECT order_id FROM app_payments WHERE id = $1', [id]);
  if (!pre.rows[0]) throw httpError(404, 'Pago no encontrado');
  const orderResult = await client.query(
    `SELECT ${ORDER_FIELDS} FROM orders o WHERE o.id = $1 FOR UPDATE`,
    [pre.rows[0].order_id]
  );
  const paymentResult = await client.query('SELECT * FROM app_payments WHERE id = $1 FOR UPDATE', [id]);
  return { order: orderResult.rows[0], payment: paymentResult.rows[0] };
};

const cleanReason = (reason, action) => {
  const text = cleanText(reason, 300);
  if (!text || text.length < 5) {
    throw httpError(400, action === 'observe'
      ? 'Escribe el motivo de la observación (lo verá el cliente).'
      : 'Escribe el motivo de la anulación.');
  }
  return text;
};

/**
 * Confirmar: el GERENTE declara que verificó el ingreso real del dinero.
 * Sin esa declaración expresa no se confirma (una captura no basta).
 */
const confirm = async (id, data, userId) => {
  if (data?.money_verified !== true) {
    throw httpError(400, 'Antes de confirmar, verifica que el dinero ingresó a la cuenta de Aló Ganagas y márcalo.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { order, payment } = await lockForReview(client, id);

    if (payment.status === 'PAGADO') throw httpError(409, 'Este pago ya fue confirmado.');
    if (payment.status === 'ANULADO') throw httpError(409, 'Este pago está anulado.');
    if (order.order_status === 'ENTREGADO') {
      throw httpError(409, 'El pedido ya fue entregado y cobrado en la entrega. No confirmes este pago: anúlalo y, si el cliente también pagó por la App, devuélvele el dinero.');
    }
    if (order.order_status === 'CANCELADO') {
      throw httpError(409, 'El pedido está cancelado. Anula este pago y devuelve el dinero al cliente si lo recibiste.');
    }
    if (round2(payment.amount) !== round2(order.total)) {
      throw httpError(409, `El monto del pago (${money(payment.amount)}) no coincide con el total del pedido (${money(order.total)}). Obsérvalo para que el cliente lo corrija.`);
    }

    // El N° de operación que Gerencia ve en su propia cuenta es la prueba del ingreso
    // y permite detectar que un mismo depósito se use para dos pedidos.
    const operation = cleanOperation(data.verified_operation_number) || payment.operation_number || null;
    if (!operation) {
      throw httpError(400, 'Escribe el N° de operación que figura en el movimiento de tu cuenta.');
    }
    const duplicate = await client.query(`
      SELECT id FROM app_payments
      WHERE id <> $1 AND status = 'PAGADO'
        AND upper(COALESCE(verified_operation_number, operation_number)) = upper($2)
      LIMIT 1
    `, [payment.id, operation]);
    if (duplicate.rows[0]) {
      throw httpError(409, `El N° de operación ${operation} ya se usó para confirmar el pago ${paymentCode(duplicate.rows[0].id)}. Revisa que no sea el mismo depósito.`);
    }

    const note = cleanText(data.note, 300);
    const updated = await client.query(`
      UPDATE app_payments
      SET status = 'PAGADO',
          verified_by = $2,
          verified_at = NOW(),
          verified_operation_number = $3,
          review_note = $4,
          updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `, [payment.id, userId, operation, note]);

    await logEvent(client, payment.id, 'CONFIRMADO', payment.status, 'PAGADO',
      note || 'Gerencia verificó el ingreso del dinero',
      { operation_number: operation, money_verified: true }, userId);

    await client.query('COMMIT');
    return { payment: updated.rows[0], order, previousStatus: payment.status };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** Observar: algo no cuadra; el cliente debe corregir y reenviar */
const observe = async (id, data, userId) => {
  const reason = cleanReason(data?.reason, 'observe');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { order, payment } = await lockForReview(client, id);

    if (payment.status === 'OBSERVADO') throw httpError(409, 'Este pago ya está observado.');
    if (payment.status === 'ANULADO') throw httpError(409, 'Este pago está anulado.');
    if (payment.status === 'PAGADO' && payment.applied_at) {
      throw httpError(409, 'Este pago ya se aplicó a la entrega del pedido; no se puede observar.');
    }

    const updated = await client.query(`
      UPDATE app_payments
      SET status = 'OBSERVADO', review_note = $2, verified_by = NULL, verified_at = NULL, updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `, [payment.id, reason]);

    await logEvent(client, payment.id, 'OBSERVADO', payment.status, 'OBSERVADO', reason, null, userId);
    await client.query('COMMIT');
    return { payment: updated.rows[0], order, previousStatus: payment.status };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/** Anular: se descarta el pago (p. ej. pedido cancelado y dinero devuelto) */
const annul = async (id, data, userId) => {
  const reason = cleanReason(data?.reason, 'annul');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { order, payment } = await lockForReview(client, id);

    if (payment.status === 'ANULADO') throw httpError(409, 'Este pago ya está anulado.');
    if (payment.status === 'PAGADO' && payment.applied_at) {
      throw httpError(409, 'Este pago ya se aplicó a la entrega del pedido; no se puede anular.');
    }

    const updated = await client.query(`
      UPDATE app_payments
      SET status = 'ANULADO', review_note = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `, [payment.id, reason]);

    await logEvent(client, payment.id, 'ANULADO', payment.status, 'ANULADO', reason, null, userId);
    await client.query('COMMIT');
    return { payment: updated.rows[0], order, previousStatus: payment.status };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Integración con la entrega del pedido (orderModel.deliver)
// ------------------------------------------------------------

/** Pago no anulado del pedido, bloqueado (llamar después de bloquear el pedido) */
const lockOpenForOrder = (client, orderId) => getOpenPayment(client, orderId, { lock: true });

const markAppliedOnDelivery = async (client, payment, userId) => {
  await client.query(`
    UPDATE app_payments
    SET applied_at = NOW(), applied_by = $2, updated_at = NOW()
    WHERE id = $1
  `, [payment.id, userId || null]);
  await logEvent(client, payment.id, 'APLICADO', 'PAGADO', 'PAGADO',
    'Pago aplicado a la entrega del pedido (el repartidor no cobró)', null, userId);
};

const voidOnDelivery = async (client, payment, userId) => {
  await client.query(`
    UPDATE app_payments
    SET status = 'ANULADO', review_note = 'El pedido se entregó y se cobró en la entrega', updated_at = NOW()
    WHERE id = $1
  `, [payment.id]);
  await logEvent(client, payment.id, 'ANULADO', payment.status, 'ANULADO',
    'El pedido se entregó y se cobró en la entrega; el pago desde la App no se envió', null, userId);
};

module.exports = {
  APP_METHODS,
  STATUSES,
  STATUS_LABELS,
  METHOD_LABELS,
  methodLabel,
  paymentCode,
  money,
  getSettings,
  setEnabled,
  getAdminSettings,
  setMethodAppEnabled,
  getClientOptions,
  getCustomerIdByUser,
  getClientOrderPayment,
  startPayment,
  assertSubmittable,
  submitPayment,
  assertCanPayNow,
  payNow,
  cancelByClient,
  list,
  stats,
  countPendingReview,
  getById,
  confirm,
  observe,
  annul,
  lockOpenForOrder,
  markAppliedOnDelivery,
  voidOnDelivery
};
