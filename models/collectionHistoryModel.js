const pool = require('../config/db');
const { normalizeSql, normalizeText } = require('../utils/textSearch');
const { getAllowedMethods, legacyOriginLabel } = require('./collectionOperationModel');
const { COLLECTION_ACTIVITY_CTE, containersAfterJoin, relatedOrdersCte } = require('./sqlFragments/collectionActivity');

/* ============================================================
   HISTORIAL DE PAGOS DEL REPARTIDOR (solo lectura)
   ------------------------------------------------------------
   - "Mis cobros":   lo que cobró / recibió el repartidor autenticado.
   - "Todos los cobros": lo de todos los repartidores (y lo recibido en oficina).
   Mismas filas que "Pagados" de Gerencia/Base: una por visita, con el cobro de dinero y el
   recojo de envases juntos aunque se hayan grabado por separado (sqlFragments/collectionActivity).

   Seguridad: columnas en LISTA BLANCA. No se devuelven comprobantes, DNI FISE, notas,
   almacén, comportamiento de pago, límite de crédito ni datos de la caja.
   ============================================================ */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT = 50;
const MAX_SEARCH_TERMS = 6;
const FISE_CODES = ['FISE', 'VALE_FISE'];

/** Estado del cobro: pagó toda la deuda, pago parcial o solo devolvió envases */
const STATUS_SQL = {
  PAID: 'f.amount > 0 AND COALESCE(f.debt_after, 0) <= 0.005',
  PARTIAL: 'f.amount > 0 AND f.debt_after > 0.005',
  CONTAINERS: 'f.amount <= 0'
};

const toInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Métodos equivalentes guardados en BD para el filtro "Tipo de pago" */
const methodCodes = (value) => {
  const method = String(value || '').trim().toUpperCase();
  if (!method) return null;
  if (FISE_CODES.includes(method)) return FISE_CODES;
  return /^[A-Z_]{2,30}$/.test(method) ? [method] : null;
};

/**
 * @param {object} query  scope=mine|all, user_id, date_from, date_to, payment_method, status, search, page, limit
 * @param {number} viewerId repartidor autenticado
 */
const normalizeFilters = (query = {}, viewerId) => {
  const scope = query.scope === 'all' ? 'all' : 'mine';
  const status = String(query.status || '').toUpperCase();
  const terms = normalizeText(query.search)
    .replace(/[%_\\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_SEARCH_TERMS);

  return {
    scope,
    viewerId,
    // En "Mis cobros" el repartidor siempre es el usuario autenticado
    user_id: scope === 'mine' ? viewerId : toInt(query.user_id),
    date_from: DATE_RE.test(query.date_from || '') ? query.date_from : null,
    date_to: DATE_RE.test(query.date_to || '') ? query.date_to : null,
    payment_method: methodCodes(query.payment_method) ? String(query.payment_method).toUpperCase() : null,
    payment_methods: methodCodes(query.payment_method),
    status: STATUS_SQL[status] ? status : null,
    page: Math.max(parseInt(query.page, 10) || 1, 1),
    limit: Math.min(Math.max(parseInt(query.limit, 10) || 15, 1), MAX_LIMIT),
    terms
  };
};

/**
 * Arma el CTE `filtered` (filas de `activity` + cliente y usuarios) y sus parámetros.
 * Con búsqueda, los pedidos relacionados se calculan antes para poder buscar por Nº de pedido.
 */
const buildFilteredSql = (filters) => {
  const params = [filters.date_from, filters.date_to, filters.user_id];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  const conditions = ['TRUE'];
  if (filters.payment_methods) {
    const methods = add(filters.payment_methods);
    // Un pago mixto (Efectivo + Yape) aparece al filtrar por cualquiera de sus métodos
    conditions.push(`(f.amount > 0 AND (
      f.payment_method = ANY(${methods}::text[])
      OR (f.payment_method = 'MIXTO' AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.mixed_payment_details) = 'array' THEN f.mixed_payment_details ELSE '[]'::jsonb END) d
        WHERE d->>'method' = ANY(${methods}::text[])
      ))
    ))`);
  }
  if (filters.status) conditions.push(`(${STATUS_SQL[filters.status]})`);

  const searching = filters.terms.length > 0;
  if (searching) {
    // Cliente, teléfono, dirección, Nº de cobro (CD-000036 o CD-36), Nº de pedido y quien cobró
    const haystack = normalizeSql(`concat_ws(' ',
      cu.full_name,
      cu.phone,
      regexp_replace(COALESCE(cu.phone, ''), '\\D', '', 'g'),
      c.address,
      c.district,
      c.reference,
      array_to_string(f.operation_numbers, ' '),
      regexp_replace(array_to_string(f.operation_numbers, ' '), '-0+', '-', 'g'),
      rs.order_numbers,
      us.full_name
    )`);
    filters.terms.forEach((term) => {
      conditions.push(`${haystack} LIKE ${add(`%${term}%`)}`);
    });
  }

  const cte = `
    ${COLLECTION_ACTIVITY_CTE},
    ${searching ? `${relatedOrdersCte('activity')},` : ''}
    filtered AS (
      SELECT f.*,
             cu.full_name AS customer_name, cu.phone AS customer_phone,
             c.address AS customer_address, c.district AS customer_district, c.reference AS customer_reference,
             us.full_name AS user_name, ur.code AS user_role,
             rg.full_name AS registered_by_name, rr.code AS registered_by_role
      FROM activity f
      JOIN customers c ON c.id = f.customer_id
      JOIN users cu ON cu.id = c.user_id
      LEFT JOIN users us ON us.id = f.user_id
      LEFT JOIN roles ur ON ur.id = us.role_id
      LEFT JOIN users rg ON rg.id = f.registered_by
      LEFT JOIN roles rr ON rr.id = rg.role_id
      ${searching ? 'LEFT JOIN related rs ON rs.source = f.source AND rs.ref = f.ref' : ''}
      WHERE ${conditions.join(' AND ')}
    )
  `;
  return { cte, params, add, searching };
};

/** Detalle del pago mixto: solo método y monto */
const MIXED_SQL = `
  CASE WHEN f.payment_method = 'MIXTO' AND jsonb_typeof(f.mixed_payment_details) = 'array' THEN (
    SELECT jsonb_agg(jsonb_build_object('method', d->>'method', 'amount', (d->>'amount')::numeric))
    FROM jsonb_array_elements(f.mixed_payment_details) d
  ) END
`;

/**
 * Movimientos que componen la visita (cobro de dinero y recojos registrados por separado),
 * en orden de hora y con su etiqueta. Solo método, monto, envases y Nº de cobro.
 */
const toParts = (parts) => (Array.isArray(parts) ? parts : []).map((part) => {
  const amount = Number(part.amount) || 0;
  const row = {
    amount,
    order_id: part.with_order ? 1 : null,
    returned_on_delivery: Boolean(part.on_delivery),
    balloons_returned: Number(part.balloons_returned) || 0,
    bidons_returned: Number(part.bidons_returned) || 0
  };
  return {
    source: part.source,
    operation_number: part.operation_number || null,
    label: part.source === 'OPERATION' ? `Cobro N° ${part.operation_number}` : legacyOriginLabel(row),
    moved_at: part.moved_at,
    amount,
    payment_method: amount > 0 ? part.payment_method || null : null,
    mixed_payment_details: Array.isArray(part.mixed_payment_details) ? part.mixed_payment_details : null,
    balloons_returned: row.balloons_returned,
    bidons_returned: row.bidons_returned
  };
});

/**
 * Historial paginado (más recientes primero) + indicadores del resultado completo.
 */
const getHistory = async (query, viewerId) => {
  const filters = normalizeFilters(query, viewerId);
  const { cte, params, add, searching } = buildFilteredSql(filters);
  const kpiParams = [...params];

  const viewerParam = add(viewerId);
  const limitParam = add(filters.limit);
  const offsetParam = add((filters.page - 1) * filters.limit);

  const [rows, kpis] = await Promise.all([
    pool.query(`
      WITH ${cte},
      page AS (
        SELECT * FROM filtered
        ORDER BY moved_at DESC, ref DESC
        LIMIT ${limitParam} OFFSET ${offsetParam}
      ),
      ${searching ? '' : `${relatedOrdersCte('page')},`}
      result AS (
        SELECT f.source, f.ref, f.operation_number, f.operation_numbers, f.order_id, f.returned_on_delivery,
               f.moved_at, f.first_moved_at,
               f.amount, f.payment_method, ${MIXED_SQL} AS mixed_payment_details,
               CASE WHEN f.amount > 0 THEN f.debt_after END AS debt_after,
               f.balloons_returned, f.bidons_returned,
               COALESCE(f.balloons_after, pend.balloons) AS balloons_after,
               COALESCE(f.bidons_after, pend.bidons) AS bidons_after,
               f.parts_count, f.parts,
               f.customer_name, f.customer_phone, f.customer_address, f.customer_district, f.customer_reference,
               f.user_id AS collected_by, f.user_name AS collected_by_name, f.user_role AS collected_by_role,
               (f.user_id = ${viewerParam}) AS is_mine,
               CASE WHEN f.registered_by IS DISTINCT FROM f.user_id THEN f.registered_by_name END AS registered_by_name,
               CASE WHEN f.registered_by IS DISTINCT FROM f.user_id THEN f.registered_by_role END AS registered_by_role,
               COALESCE(rel.related_orders, '[]'::jsonb) AS related_orders
        FROM page f
        LEFT JOIN related rel ON rel.source = f.source AND rel.ref = f.ref
        ${containersAfterJoin('f')}
      )
      SELECT * FROM result
      ORDER BY moved_at DESC, ref DESC
    `, params),
    pool.query(`
      WITH ${cte}
      SELECT COUNT(*)::int AS records,
             COUNT(*) FILTER (WHERE amount > 0)::int AS collections,
             COUNT(*) FILTER (WHERE amount <= 0)::int AS returns,
             COALESCE(SUM(amount), 0)::float AS amount,
             COUNT(*) FILTER (WHERE amount > 0 AND debt_after > 0.005)::int AS partial,
             COUNT(DISTINCT user_id)::int AS collectors,
             COALESCE(SUM(balloons_returned), 0)::int AS balloons,
             COALESCE(SUM(bidons_returned), 0)::int AS bidons
      FROM filtered
    `, kpiParams)
  ]);

  const summary = kpis.rows[0];
  const total = summary.records;

  return {
    scope: filters.scope,
    filters: {
      user_id: filters.scope === 'all' ? filters.user_id : null,
      date_from: filters.date_from,
      date_to: filters.date_to,
      payment_method: filters.payment_method,
      status: filters.status
    },
    data: rows.rows.map(({ order_id, returned_on_delivery, parts, ...row }) => ({
      ...row,
      id: `${row.source}-${row.ref}`,
      origin_label: row.source === 'LEGACY'
        ? legacyOriginLabel({ ...row, order_id, returned_on_delivery })
        : null,
      parts: toParts(parts)
    })),
    summary: { ...summary, amount: Math.round(summary.amount * 100) / 100 },
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1)
    }
  };
};

/**
 * Opciones de los filtros: repartidores (solo nombre) y métodos de pago de cobranza.
 */
const getFilterOptions = async () => {
  const [collectors, methods] = await Promise.all([
    pool.query(`
      SELECT u.id, u.full_name
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE r.code = 'REPARTIDOR'
        AND (
          u.status = 'active'
          OR EXISTS (SELECT 1 FROM customer_collection_operations o WHERE o.collected_by = u.id AND o.status = 'active')
          OR EXISTS (
            SELECT 1 FROM customer_credit_transactions t
            WHERE t.collected_by = u.id AND t.transaction_type = 'ABONO' AND t.status = 'active'
          )
        )
      ORDER BY u.full_name
    `),
    getAllowedMethods()
  ]);

  const codes = [];
  [...methods, 'MIXTO'].forEach((m) => {
    const code = FISE_CODES.includes(m) ? 'VALE_FISE' : m;
    if (!codes.includes(code)) codes.push(code);
  });

  return { collectors: collectors.rows, payment_methods: codes };
};

module.exports = {
  normalizeFilters,
  getHistory,
  getFilterOptions
};
