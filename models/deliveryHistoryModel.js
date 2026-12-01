const pool = require('../config/db');
const { ORDER_ORIGIN_JOIN, ORDER_ORIGIN_SQL } = require('./sqlFragments/orderOrigin');

/* ============================================================
   HISTORIAL DE PEDIDOS DEL REPARTIDOR (solo lectura)
   ------------------------------------------------------------
   - "Mis entregas":       pedidos atendidos por el repartidor autenticado.
   - "Todas las entregas": pedidos atendidos por cualquier repartidor.

   Seguridad: las columnas van en LISTA BLANCA. Nunca se devuelven montos
   cobrados ni vuelto, comprobantes, deuda / crédito / comportamiento de pago
   del cliente, puntos Ganagas, DNI, costos o utilidad, notas internas ni
   pre-registros. Solo lo necesario para coordinar y ubicar entregas.
   ============================================================ */

/** Estados que forman parte del historial (pedidos que ya tienen repartidor) */
const HISTORY_STATUSES = ['ASIGNADO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO'];

/** Filtro "Tipo de pago" -> métodos equivalentes guardados en BD */
const PAYMENT_FILTERS = {
  EFECTIVO: ['EFECTIVO'],
  YAPE: ['YAPE'],
  PLIN: ['PLIN'],
  TRANSFERENCIA: ['TRANSFERENCIA'],
  CREDITO: ['CREDITO'],
  VALE_FISE: ['VALE_FISE', 'FISE'],
  MIXTO: ['MIXTO']
};

const ORIGIN_FILTERS = ['CLIENTE', 'BASE', 'GERENCIA', 'REPARTIDOR'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT = 50;
const MAX_SEARCH_TERMS = 6;

/** Momento de la última atención: entrega, salida, asignación o creación */
const ACTIVITY_AT_SQL = `COALESCE(o.delivery_datetime, o.in_transit_datetime, o.assignment_datetime, o.order_datetime)`;
const LIMA_ACTIVITY_DATE_SQL = `(${ACTIVITY_AT_SQL} AT TIME ZONE 'America/Lima')::date`;

/**
 * Forma de pago efectiva (igual que getEffectivePaymentMethod del frontend):
 * lo cobrado al entregar (actual_payment_method) o lo elegido al crear el pedido;
 * un pedido a crédito sin método definido es CREDITO.
 */
const EFFECTIVE_PAYMENT_SQL = `
  CASE
    WHEN o.is_credit AND COALESCE(NULLIF(o.actual_payment_method, ''), o.payment_method::text, 'PENDIENTE') = 'PENDIENTE'
      THEN 'CREDITO'
    ELSE COALESCE(NULLIF(o.actual_payment_method, ''), o.payment_method::text)
  END`;

/** Texto sin tildes y en minúsculas (búsqueda universal) */
const normalizeSql = (expr) =>
  `translate(lower(COALESCE(${expr}, '')), 'áéíóúüñàèìòùÁÉÍÓÚÜÑ', 'aeiouunaeiouaeiouun')`;

const normalizeText = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Pedido + cliente + repartidor en un solo texto donde buscar cada palabra */
const SEARCH_HAYSTACK_SQL = normalizeSql(`concat_ws(' ',
  o.order_number,
  u.full_name,
  u.phone,
  regexp_replace(COALESCE(u.phone, ''), '\\D', '', 'g'),
  o.delivery_address,
  o.delivery_reference,
  c.address,
  c.district,
  du.full_name
)`);

const BASE_JOINS = `
  JOIN customers c ON c.id = o.customer_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN users du ON du.id = o.deliverer_id
  ${ORDER_ORIGIN_JOIN}
`;

/**
 * Normaliza los filtros recibidos por query string.
 * @param {object} query
 * @param {number} viewerId repartidor autenticado
 */
const normalizeFilters = (query = {}, viewerId) => {
  const scope = query.scope === 'all' ? 'all' : 'mine';
  const status = String(query.order_status || '').toUpperCase();
  const payment = String(query.payment_method || '').toUpperCase();
  const origin = String(query.origin || '').toUpperCase();

  const terms = normalizeText(query.search)
    .replace(/[%_\\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_SEARCH_TERMS);

  return {
    viewerId,
    scope,
    page: Math.max(parseInt(query.page, 10) || 1, 1),
    limit: Math.min(Math.max(parseInt(query.limit, 10) || 15, 1), MAX_LIMIT),
    // En "Mis entregas" el repartidor siempre es el usuario autenticado
    deliverer_id: scope === 'mine' ? viewerId : (parseInt(query.deliverer_id, 10) || null),
    order_status: HISTORY_STATUSES.includes(status) ? status : null,
    payment_methods: PAYMENT_FILTERS[payment] || null,
    origin: ORIGIN_FILTERS.includes(origin) ? origin : null,
    product_id: parseInt(query.product_id, 10) || null,
    date_from: DATE_RE.test(query.date_from || '') ? query.date_from : null,
    date_to: DATE_RE.test(query.date_to || '') ? query.date_to : null,
    terms
  };
};

const buildWhere = (filters) => {
  const params = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  const conditions = [
    `o.status != 0`,
    `o.deliverer_id IS NOT NULL`,
    `o.order_status::text = ANY(${add(HISTORY_STATUSES)}::text[])`
  ];

  if (filters.deliverer_id) conditions.push(`o.deliverer_id = ${add(filters.deliverer_id)}`);
  if (filters.order_status) conditions.push(`o.order_status::text = ${add(filters.order_status)}`);
  if (filters.date_from) conditions.push(`${LIMA_ACTIVITY_DATE_SQL} >= ${add(filters.date_from)}::date`);
  if (filters.date_to) conditions.push(`${LIMA_ACTIVITY_DATE_SQL} <= ${add(filters.date_to)}::date`);
  if (filters.origin) conditions.push(`(${ORDER_ORIGIN_SQL}) = ${add(filters.origin)}`);

  if (filters.payment_methods) {
    const methods = add(filters.payment_methods);
    // Un pago mixto (Efectivo + Yape) aparece al filtrar por cualquiera de sus métodos
    conditions.push(`(
      (${EFFECTIVE_PAYMENT_SQL}) = ANY(${methods}::text[])
      OR EXISTS (
        SELECT 1 FROM order_payments op
        WHERE op.order_id = o.id AND op.status = 'active'
          AND op.payment_method = ANY(${methods}::text[])
      )
    )`);
  }

  if (filters.product_id) {
    conditions.push(`EXISTS (
      SELECT 1 FROM order_details od
      WHERE od.order_id = o.id AND od.status = 1 AND od.product_id = ${add(filters.product_id)}
    )`);
  }

  // Búsqueda universal: cada palabra debe aparecer en el pedido, el cliente,
  // la dirección, el teléfono, el repartidor o algún producto
  filters.terms.forEach((term) => {
    const like = add(`%${term}%`);
    conditions.push(`(
      ${SEARCH_HAYSTACK_SQL} LIKE ${like}
      OR EXISTS (
        SELECT 1 FROM order_details od
        JOIN products p ON p.id = od.product_id
        WHERE od.order_id = o.id AND od.status = 1
          AND ${normalizeSql('p.name')} LIKE ${like}
      )
    )`);
  });

  return { where: conditions.join(' AND '), params, add };
};

/**
 * Historial paginado (más recientes primero).
 * @returns {{ data: object[], pagination: object, scope: string }}
 */
const getHistory = async (query, viewerId) => {
  const filters = normalizeFilters(query, viewerId);
  const { where, params, add } = buildWhere(filters);

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM orders o ${BASE_JOINS} WHERE ${where}`,
    params
  );
  const total = countResult.rows[0]?.total || 0;

  const viewerParam = add(viewerId);
  const limitParam = add(filters.limit);
  const offsetParam = add((filters.page - 1) * filters.limit);

  const result = await pool.query(`
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.order_datetime,
      o.scheduled_at,
      o.assignment_datetime,
      o.in_transit_datetime,
      o.arrived_at,
      o.delivery_datetime,
      ${ACTIVITY_AT_SQL} AS activity_at,
      o.delivery_address,
      o.delivery_reference,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      o.deliverer_id,
      du.full_name AS deliverer_name,
      (o.deliverer_id = ${viewerParam}) AS is_mine,
      o.total,
      ${EFFECTIVE_PAYMENT_SQL} AS payment_method,
      COALESCE((
        SELECT json_agg(DISTINCT op.payment_method)
        FROM order_payments op
        WHERE op.order_id = o.id AND op.status = 'active'
      ), '[]'::json) AS payment_methods,
      ${ORDER_ORIGIN_SQL} AS order_origin,
      origin_user.full_name AS created_by_name,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', od.id,
          'product_id', od.product_id,
          'product_name', p.name,
          'product_type', p.product_type,
          'image_path', p.image_path,
          'quantity', od.quantity,
          'is_exchange', od.is_exchange,
          'includes_container', od.includes_container,
          'line_total', od.subtotal + COALESCE(od.container_subtotal, 0),
          'empty_received', COALESCE(od.empty_received, 0),
          'extra_returned', COALESCE(od.extra_returned, 0)
        ) ORDER BY od.id)
        FROM order_details od
        JOIN products p ON p.id = od.product_id
        WHERE od.order_id = o.id AND od.status = 1
      ), '[]'::json) AS details,
      -- Vacíos registrados al confirmar la entrega (mismo criterio que DeliveryCard)
      COALESCE((
        SELECT SUM(COALESCE(od.empty_received, 0) + COALESCE(od.extra_returned, 0))
        FROM order_details od
        WHERE od.order_id = o.id AND od.status = 1
      ), 0)::int AS empties_received,
      -- Envases que el cliente quedó debiendo en esta entrega (préstamo)
      COALESCE((
        SELECT SUM(COALESCE(ce.loan_quantity, 0))
        FROM cylinder_exchanges ce
        WHERE ce.order_id = o.id AND ce.status = 1
      ), 0)::int AS containers_loaned
    FROM orders o
    ${BASE_JOINS}
    WHERE ${where}
    ORDER BY ${ACTIVITY_AT_SQL} DESC, o.id DESC
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `, params);

  return {
    scope: filters.scope,
    data: result.rows,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1)
    }
  };
};

/**
 * Opciones de los filtros: repartidores (solo nombre) y productos vendidos.
 */
const getFilterOptions = async () => {
  const [deliverers, products] = await Promise.all([
    pool.query(`
      SELECT u.id, u.full_name
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'REPARTIDOR'
        AND (
          u.status = 'active'
          OR EXISTS (SELECT 1 FROM orders o WHERE o.deliverer_id = u.id AND o.status != 0)
        )
      ORDER BY u.full_name
    `),
    pool.query(`
      SELECT p.id, p.name
      FROM products p
      WHERE EXISTS (
        SELECT 1 FROM order_details od
        JOIN orders o ON o.id = od.order_id
        WHERE od.product_id = p.id AND od.status = 1
          AND o.status != 0 AND o.deliverer_id IS NOT NULL
      )
      ORDER BY p.name
    `)
  ]);

  return {
    deliverers: deliverers.rows,
    products: products.rows
  };
};

module.exports = {
  HISTORY_STATUSES,
  PAYMENT_FILTERS,
  ORIGIN_FILTERS,
  normalizeFilters,
  getHistory,
  getFilterOptions
};
