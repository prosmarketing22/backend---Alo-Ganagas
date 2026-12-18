const {
  pool,
  HomeServiceError,
  kindNoun,
  cleanText,
  round2,
  parseMoney,
  toInt,
  formatMoney,
  addEvent,
  lockRequest,
  withTransaction,
  getSettings
} = require('./homeServiceShared');
const inventoryService = require('../services/inventoryService');
const { UNIT_PRODUCT_TYPES } = require('../utils/productTypes');

// ============================================================
// SERVICIOS A DOMICILIO - Costos del servicio
//
// Costo total = Productos e insumos + Mano de obra + Otros costos directos
// Utilidad    = Precio de venta − Costo total
//
// - Productos del inventario: se descuentan del almacén de insumos (SALIDA) en el momento
//   en que se usan (o cuando Gerencia/Base aprueban la solicitud del repartidor). Su costo
//   es el costo de compra del producto (products.cost), congelado en el registro.
//   Nunca pasan por un pedido, así que no aparecen como venta en la Utilidad de productos:
//   el costo se cuenta UNA sola vez, como costo del servicio.
// - Insumos comprados afuera: el repartidor los registra con su costo y siempre requieren
//   aprobación; Gerencia/Base los registran ya aprobados.
// - Mano de obra: se calcula con las tarifas del GERENTE (fijo por servicio o por hora,
//   técnico y ayudante). Solo el GERENTE puede corregirla en un servicio.
// - home_service_requests.materials_cost = suma de insumos APROBADOS activos (única fuente).
// ============================================================

const ITEM_SOURCES = ['INVENTARIO', 'EXTERNO'];
const MAX_ITEMS_PER_SERVICE = 60;
const MAX_QUANTITY = 99999;

const WORKER_ITEM_STATUSES = ['EN_DOMICILIO', 'EN_PROCESO'];
const BASE_ITEM_STATUSES = ['CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'EN_DOMICILIO', 'EN_PROCESO'];
const GERENTE_ITEM_STATUSES = [...BASE_ITEM_STATUSES, 'FINALIZADO'];

const quantityText = (n) => {
  const value = Number(n);
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
};

// ------------------------------------------------------------
// Lecturas
// ------------------------------------------------------------

/** Productos que se pueden usar en un servicio (sin envase) con el stock del almacén de insumos */
const getItemsCatalog = async (warehouseId) => {
  const { rows } = await pool.query(`
    SELECT p.id, p.code, p.name, p.product_type, p.image_path,
           COALESCE(p.cost, 0)::float AS unit_cost,
           COALESCE(pws.available_stock, 0)::float AS stock,
           mu.name AS unit_name, mu.abbreviation AS unit_abbreviation,
           COALESCE(mu.allows_decimals, FALSE) AS allows_decimals,
           b.name AS brand
    FROM products p
    LEFT JOIN measurement_units mu ON mu.id = p.unit_id
    LEFT JOIN brands b ON b.id = p.brand_id
    LEFT JOIN product_warehouse_stock pws ON pws.product_id = p.id AND pws.warehouse_id = $1
    WHERE p.product_type = ANY($2::varchar[]) AND p.status = 'active'
    ORDER BY (COALESCE(pws.available_stock, 0) > 0) DESC, p.product_type, p.name
  `, [warehouseId || null, UNIT_PRODUCT_TYPES]);
  return rows;
};

const listItems = async (requestId, conn = pool) => {
  const { rows } = await conn.query(`
    SELECT i.*, i.quantity::float AS quantity, i.unit_cost::float AS unit_cost, i.total_cost::float AS total_cost,
           i.extra_charge::float AS extra_charge,
           reg.full_name AS registered_by_name,
           dcb.full_name AS decided_by_name,
           vb.full_name AS voided_by_name,
           w.name AS warehouse_name
    FROM home_service_items i
    LEFT JOIN users reg ON reg.id = i.user_id_registration
    LEFT JOIN users dcb ON dcb.id = i.decided_by
    LEFT JOIN users vb ON vb.id = i.voided_by
    LEFT JOIN warehouses w ON w.id = i.warehouse_id
    WHERE i.request_id = $1
    ORDER BY i.date_time_registration ASC, i.id ASC
  `, [requestId]);
  return rows;
};

/** Recalcula insumos (aprobados y activos) y mano de obra del servicio */
const recalcCosts = (conn, requestId) => conn.query(`
  UPDATE home_service_requests r
  SET materials_cost = COALESCE((
        SELECT SUM(i.total_cost) FROM home_service_items i
        WHERE i.request_id = r.id AND i.status = 'active' AND i.approval_status = 'APROBADO'
      ), 0),
      labor_cost = r.technician_labor_cost + r.helper_labor_cost,
      date_time_modification = NOW()
  WHERE r.id = $1
`, [requestId]);

// ------------------------------------------------------------
// Inventario
// ------------------------------------------------------------

/** SALIDA del almacén de insumos para un producto del inventario usado en el servicio */
const consumeStock = async (client, item, request, warehouse, userId) => {
  if (!warehouse) throw new HomeServiceError('No hay un almacén activo para descontar los productos. Gerencia lo define en Configuración › Servicios.', 409);
  let movement;
  try {
    movement = await inventoryService.updateStock({
      product_id: item.product_id,
      warehouse_id: warehouse.id,
      movement_type: 'SALIDA',
      quantity: Number(item.quantity),
      reason: `Usado en el servicio ${request.code} (${kindNoun(request.service_kind)})`,
      reference_document: request.code
    }, userId, client);
  } catch (stockError) {
    const detail = /Disponible: ([\d.]+)/.exec(stockError.message || '');
    throw new HomeServiceError(
      detail
        ? `Stock insuficiente de "${item.name}" en ${warehouse.name}. Disponible: ${Number(detail[1])}`
        : (stockError.message || 'No se pudo descontar el producto del almacén'),
      409,
      'STOCK'
    );
  }
  await client.query('UPDATE inventory_movements SET home_service_request_id = $1 WHERE id = $2', [request.id, movement.id]);
  await client.query(
    'UPDATE home_service_items SET inventory_movement_id = $2, warehouse_id = $3 WHERE id = $1',
    [item.id, movement.id, warehouse.id]
  );
  return movement;
};

/** Devuelve al almacén lo descontado por un insumo que se anula */
const restoreStock = async (client, item, request, userId) => {
  if (!item.inventory_movement_id || item.reversal_movement_id) return null;
  const movement = await inventoryService.updateStock({
    product_id: item.product_id,
    warehouse_id: item.warehouse_id,
    movement_type: 'ENTRADA',
    quantity: Number(item.quantity),
    reason: `Devolución: insumo anulado del servicio ${request.code}`,
    reference_document: request.code
  }, userId, client);
  await client.query('UPDATE inventory_movements SET home_service_request_id = $1 WHERE id = $2', [request.id, movement.id]);
  await client.query('UPDATE home_service_items SET reversal_movement_id = $2 WHERE id = $1', [item.id, movement.id]);
  return movement;
};

// ------------------------------------------------------------
// Registro de insumos
// ------------------------------------------------------------

const ensureItemPermission = (current, user) => {
  if (current.status === 'CANCELADO') throw new HomeServiceError('El servicio está cancelado', 409);
  if (user.role === 'REPARTIDOR') {
    if (current.worker_id !== user.id) throw new HomeServiceError('Este servicio ya no está asignado a ti', 403);
    if (!WORKER_ITEM_STATUSES.includes(current.status)) {
      throw new HomeServiceError('Registra los productos cuando estés en el domicilio o con el servicio iniciado', 409);
    }
    return;
  }
  const allowed = user.role === 'GERENTE' ? GERENTE_ITEM_STATUSES : BASE_ITEM_STATUSES;
  if (!allowed.includes(current.status)) {
    throw new HomeServiceError(current.status === 'FINALIZADO'
      ? 'El servicio ya finalizó: solo Gerencia puede corregir sus insumos'
      : 'Primero confirma o programa el servicio', 409);
  }
};

/**
 * Agregar un producto del inventario o un insumo externo.
 * Repartidor: los externos siempre piden aprobación; los del inventario, según la regla del
 * tipo de servicio. Gerencia/Base: quedan aprobados y se descuentan al instante.
 */
const addItem = async (requestId, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, requestId);
  ensureItemPermission(current, user);
  const settings = await getSettings(client);

  const { rows: countRows } = await client.query(
    "SELECT COUNT(*)::int AS n FROM home_service_items WHERE request_id = $1 AND status = 'active'",
    [requestId]
  );
  if (countRows[0].n >= MAX_ITEMS_PER_SERVICE) throw new HomeServiceError(`Máximo ${MAX_ITEMS_PER_SERVICE} productos por servicio`, 409);

  const source = String(payload.source || '').toUpperCase();
  if (!ITEM_SOURCES.includes(source)) throw new HomeServiceError('Indica si el producto es del inventario o comprado afuera');

  const quantity = Number(payload.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) throw new HomeServiceError('Ingresa una cantidad válida');
  const note = cleanText(payload.note ?? payload.request_note, 300) || null;
  const isWorker = user.role === 'REPARTIDOR';

  let item;
  if (source === 'INVENTARIO') {
    const productId = toInt(payload.product_id);
    if (!productId) throw new HomeServiceError('Selecciona el producto del inventario');
    const { rows } = await client.query(`
      SELECT p.id, p.name, p.product_type, p.status, COALESCE(p.cost, 0) AS cost,
             mu.name AS unit_name, COALESCE(mu.allows_decimals, FALSE) AS allows_decimals
      FROM products p
      LEFT JOIN measurement_units mu ON mu.id = p.unit_id
      WHERE p.id = $1
    `, [productId]);
    const product = rows[0];
    if (!product || product.status !== 'active' || !UNIT_PRODUCT_TYPES.includes(product.product_type)) {
      throw new HomeServiceError('El producto ya no está disponible en el inventario');
    }
    if (!product.allows_decimals && !Number.isInteger(quantity)) {
      throw new HomeServiceError(`La cantidad de "${product.name}" debe ser un número entero`);
    }
    const needsApproval = isWorker && settings.approval_rules[current.service_kind]?.inventory === true;
    if (needsApproval && (!note || note.length < 3)) throw new HomeServiceError('Explica para qué necesitas el producto (lo verá la oficina al aprobarlo)');
    const unitCost = round2(product.cost);
    const { rows: inserted } = await client.query(`
      INSERT INTO home_service_items
        (request_id, source, product_id, name, unit_name, quantity, unit_cost, total_cost, approval_status,
         request_note, registered_role, user_id_registration)
      VALUES ($1, 'INVENTARIO', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [requestId, product.id, product.name, product.unit_name, quantity, unitCost, round2(unitCost * quantity),
      needsApproval ? 'PENDIENTE' : 'APROBADO', note, user.role, user.id]);
    item = inserted[0];
    if (!needsApproval) await consumeStock(client, item, current, settings.items_warehouse, user.id);
  } else {
    const name = cleanText(payload.name, 120);
    if (name.length < 2) throw new HomeServiceError('Escribe el nombre del insumo');
    const unitCost = parseMoney(payload.unit_cost, 'el costo unitario', { allowNull: false });
    const needsApproval = isWorker;
    if (needsApproval && (!note || note.length < 3)) throw new HomeServiceError('Explica dónde lo compraste o para qué se usó (lo verá la oficina al aprobarlo)');
    const { rows: inserted } = await client.query(`
      INSERT INTO home_service_items
        (request_id, source, name, unit_name, quantity, unit_cost, total_cost, approval_status,
         request_note, registered_role, user_id_registration)
      VALUES ($1, 'EXTERNO', $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *
    `, [requestId, name, cleanText(payload.unit_name, 40) || null, quantity, unitCost, round2(unitCost * quantity),
      needsApproval ? 'PENDIENTE' : 'APROBADO', note, user.role, user.id]);
    item = inserted[0];
  }

  await recalcCosts(client, requestId);
  const pending = item.approval_status === 'PENDIENTE';
  await addEvent(client, requestId, {
    type: pending ? 'APROBACION' : 'INSUMO',
    message: `${pending ? 'Solicitud de aprobación' : 'Insumo registrado'}: ${item.name} × ${quantityText(item.quantity)} · ${formatMoney(item.total_cost)}${item.source === 'EXTERNO' ? ' (comprado afuera)' : ''}${note ? ` · ${note}` : ''}`,
    userId: user.id,
    role: user.role
  });
  return { item, pendingApproval: pending, request: current };
});

/**
 * Aprobar o rechazar lo que pidió el repartidor (Gerencia o Base).
 * Al aprobar un producto del inventario se descuenta del almacén. Con extra_charge se suma
 * ese monto al precio del servicio (autorización de costo adicional al cliente).
 */
const decideItem = async (requestId, itemId, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, requestId);
  if (['CANCELADO', 'FINALIZADO'].includes(current.status)) throw new HomeServiceError('El servicio ya no está en atención', 409);
  const { rows } = await client.query('SELECT * FROM home_service_items WHERE id = $1 AND request_id = $2 FOR UPDATE', [itemId, requestId]);
  const item = rows[0];
  if (!item || item.status !== 'active') throw new HomeServiceError('Producto no encontrado', 404);
  if (item.approval_status !== 'PENDIENTE') throw new HomeServiceError('Esta solicitud ya fue respondida', 409);

  const approve = payload.approve === true;
  const note = cleanText(payload.note, 300) || null;
  if (!approve && (!note || note.length < 3)) throw new HomeServiceError('Indica el motivo del rechazo (lo verá el repartidor)');
  const extraCharge = approve ? (parseMoney(payload.extra_charge, 'el monto adicional al cliente') || 0) : 0;

  await client.query(`
    UPDATE home_service_items
    SET approval_status = $2, decision_note = $3, decided_by = $4, decided_at = NOW(), extra_charge = $5
    WHERE id = $1
  `, [itemId, approve ? 'APROBADO' : 'RECHAZADO', note, user.id, extraCharge]);

  if (approve && item.source === 'INVENTARIO') {
    const settings = await getSettings(client);
    await consumeStock(client, item, current, settings.items_warehouse, user.id);
  }

  let priceMessage = '';
  if (extraCharge > 0) {
    const base = current.agreed_price !== null ? Number(current.agreed_price) : (current.estimated_price !== null ? Number(current.estimated_price) : 0);
    const nextPrice = round2(base + extraCharge);
    await client.query('UPDATE home_service_requests SET agreed_price = $2, requires_quote = false WHERE id = $1', [requestId, nextPrice]);
    priceMessage = ` · precio del servicio: ${formatMoney(base)} → ${formatMoney(nextPrice)}`;
  }

  await recalcCosts(client, requestId);
  await addEvent(client, requestId, {
    type: 'APROBACION',
    message: `${approve ? 'Aprobado' : 'Rechazado'}: ${item.name} × ${quantityText(item.quantity)} (${formatMoney(item.total_cost)})${note ? ` · ${note}` : ''}${priceMessage}`,
    userId: user.id,
    role: user.role
  });
  return { item: { ...item, approval_status: approve ? 'APROBADO' : 'RECHAZADO' }, approved: approve, extraCharge, workerId: current.worker_id };
});

/** Anular un insumo (devuelve al almacén lo descontado) */
const voidItem = async (requestId, itemId, user, reasonIn) => withTransaction(async (client) => {
  const current = await lockRequest(client, requestId);
  const { rows } = await client.query('SELECT * FROM home_service_items WHERE id = $1 AND request_id = $2 FOR UPDATE', [itemId, requestId]);
  const item = rows[0];
  if (!item || item.status !== 'active') throw new HomeServiceError('Producto no encontrado', 404);
  const reason = cleanText(reasonIn, 300) || (user.role === 'REPARTIDOR' ? 'Quitado por el repartidor' : null);
  if (!reason || reason.length < 3) throw new HomeServiceError('Indica el motivo para quitar el producto');

  if (user.role === 'REPARTIDOR') {
    if (current.worker_id !== user.id) throw new HomeServiceError('Este servicio ya no está asignado a ti', 403);
    if (!WORKER_ITEM_STATUSES.includes(current.status)) throw new HomeServiceError('El servicio ya no está en atención', 409);
    if (item.user_id_registration !== user.id) throw new HomeServiceError('Solo puedes quitar los productos que registraste tú', 403);
  } else if (current.status === 'CANCELADO' || (current.status === 'FINALIZADO' && user.role !== 'GERENTE')) {
    throw new HomeServiceError('Solo Gerencia puede corregir los insumos de un servicio finalizado', 409);
  }

  await restoreStock(client, item, current, user.id);
  await client.query(`
    UPDATE home_service_items SET status = 'void', void_reason = $2, voided_by = $3, voided_at = NOW() WHERE id = $1
  `, [itemId, reason, user.id]);
  await recalcCosts(client, requestId);
  await addEvent(client, requestId, {
    type: 'INSUMO',
    message: `Insumo quitado: ${item.name} × ${quantityText(item.quantity)}${item.inventory_movement_id ? ' (devuelto al almacén)' : ''} · ${reason}${Number(item.extra_charge) > 0 ? ` · el adicional de ${formatMoney(item.extra_charge)} sigue en el precio` : ''}`,
    userId: user.id,
    role: user.role
  });
  return { item };
});

// ------------------------------------------------------------
// Mano de obra
// ------------------------------------------------------------

/** Mano de obra según las tarifas del GERENTE */
const computeLabor = (settings, kind, { hasHelper = false, hours = null }) => {
  const rate = settings.labor_rates?.[kind] || {};
  const tech = Number(rate.technician_rate) || 0;
  const helper = Number(rate.helper_rate) || 0;
  if (rate.mode === 'POR_HORA') {
    const h = Number(hours) > 0 ? Number(hours) : 0;
    return { technician: round2(tech * h), helper: hasHelper ? round2(helper * h) : 0 };
  }
  return { technician: round2(tech), helper: hasHelper ? round2(helper) : 0 };
};

/** Horas entre el inicio y ahora (para sugerir las horas trabajadas) */
const elapsedHours = (startedAt) => {
  if (!startedAt) return null;
  const ms = Date.now() - new Date(startedAt).getTime();
  return ms > 0 ? Math.max(0.25, Math.round((ms / 3600000) * 4) / 4) : null;
};

/**
 * Al finalizar: ayudante, horas y mano de obra calculada (si Gerencia no la fijó a mano).
 * Debe llamarse dentro de la transacción del cierre.
 */
const applyLaborOnFinish = async (client, current, settings, payload) => {
  const helperName = cleanText(payload.helper_name, 120) || null;
  let hours = null;
  if (payload.labor_hours !== undefined && payload.labor_hours !== null && payload.labor_hours !== '') {
    hours = Number(payload.labor_hours);
    if (!Number.isFinite(hours) || hours < 0 || hours > 48) throw new HomeServiceError('Las horas trabajadas no son válidas');
    hours = round2(hours);
  } else {
    hours = elapsedHours(current.started_at);
  }
  if (current.labor_set_by_manager) {
    await client.query('UPDATE home_service_requests SET helper_name = COALESCE(helper_name, $2), labor_hours = COALESCE(labor_hours, $3) WHERE id = $1', [current.id, helperName, hours]);
    return;
  }
  const labor = computeLabor(settings, current.service_kind, { hasHelper: Boolean(helperName), hours });
  await client.query(`
    UPDATE home_service_requests
    SET helper_name = $2, labor_hours = $3, technician_labor_cost = $4, helper_labor_cost = $5
    WHERE id = $1
  `, [current.id, helperName, hours, labor.technician, labor.helper]);
};

/**
 * Costos que corrige el GERENTE en un servicio: mano de obra (técnico, ayudante, horas)
 * y otros costos directos autorizados.
 */
const setCostsByManager = async (requestId, user, payload) => withTransaction(async (client) => {
  const current = await lockRequest(client, requestId);
  if (current.status === 'CANCELADO') throw new HomeServiceError('El servicio está cancelado', 409);
  const technician = parseMoney(payload.technician_labor_cost, 'la mano de obra del técnico') ?? 0;
  const helperName = payload.helper_name === undefined ? current.helper_name : (cleanText(payload.helper_name, 120) || null);
  const helper = parseMoney(payload.helper_labor_cost, 'la mano de obra del ayudante') ?? 0;
  if (helper > 0 && !helperName) throw new HomeServiceError('Indica el nombre del ayudante');
  let hours = current.labor_hours;
  if (payload.labor_hours !== undefined) {
    if (payload.labor_hours === null || payload.labor_hours === '') hours = null;
    else {
      hours = Number(payload.labor_hours);
      if (!Number.isFinite(hours) || hours < 0 || hours > 48) throw new HomeServiceError('Las horas trabajadas no son válidas');
    }
  }
  const otherCosts = parseMoney(payload.other_costs, 'los otros costos') ?? 0;
  const otherNote = cleanText(payload.other_costs_note, 200) || null;
  if (otherCosts > 0 && !otherNote) throw new HomeServiceError('Detalla los otros costos directos (movilidad, pasajes…)');

  await client.query(`
    UPDATE home_service_requests
    SET technician_labor_cost = $2, helper_name = $3, helper_labor_cost = $4, labor_hours = $5,
        other_costs = $6, other_costs_note = $7, labor_set_by_manager = true,
        user_id_modification = $8, date_time_modification = NOW()
    WHERE id = $1
  `, [requestId, technician, helperName, helper, hours, otherCosts, otherNote, user.id]);
  await recalcCosts(client, requestId);
  await addEvent(client, requestId, {
    type: 'COSTOS',
    message: `Costos corregidos por Gerencia: técnico ${formatMoney(technician)}${helperName ? ` · ayudante ${helperName} ${formatMoney(helper)}` : ''}${hours !== null && hours !== undefined ? ` · ${Number(hours)} h` : ''} · otros ${formatMoney(otherCosts)}`,
    userId: user.id,
    role: user.role
  });
});

module.exports = {
  ITEM_SOURCES,
  getItemsCatalog,
  listItems,
  recalcCosts,
  addItem,
  decideItem,
  voidItem,
  computeLabor,
  elapsedHours,
  applyLaborOnFinish,
  setCostsByManager
};
