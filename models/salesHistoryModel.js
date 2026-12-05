const pool = require('../config/db');
const { CREDIT_STATUS_JOIN, CREDIT_STATUS_COLUMNS } = require('./sqlFragments/orderCreditStatus');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

/* ============================================================
   FRAGMENTOS SQL DEL HISTORIAL DE VENTAS
   ============================================================ */

/** Tipos de venta por línea de pedido */
const SALE_TYPES = ['COMPLETO', 'RECARGA', 'NORMAL'];

/**
 * Tipo de venta de una línea:
 *  - COMPLETO: balón de gas / bidón de agua vendido con el envase incluido
 *  - RECARGA:  balón / bidón vendido solo como recarga (intercambio de envase)
 *  - NORMAL:   productos sin envase retornable (accesorios, otros)
 */
const saleTypeSql = (od = 'od', p = 'p') => `
  CASE
    WHEN ${p}.product_type IN ('BALON_GAS', 'BIDON_AGUA') THEN
      CASE WHEN COALESCE(${od}.includes_container, false) THEN 'COMPLETO' ELSE 'RECARGA' END
    ELSE 'NORMAL'
  END`;

/** Total de la línea (incluye el envase cuando se vendió completo) */
const lineTotalSql = (od = 'od') => `(${od}.subtotal + COALESCE(${od}.container_subtotal, 0))`;

/** Precio unitario efectivo de la línea (contenido + envase si aplica) */
const lineUnitPriceSql = (od = 'od') => `(
  ${od}.unit_price + CASE WHEN COALESCE(${od}.includes_container, false)
                          THEN COALESCE(${od}.container_price, 0) ELSE 0 END
)`;

/** Fecha del pedido en hora de Lima (los filtros llegan como YYYY-MM-DD locales) */
const LIMA_ORDER_DATE_SQL = `(o.order_datetime AT TIME ZONE 'America/Lima')::date`;

const ORDER_JOINS = `
  LEFT JOIN customers c ON c.id = o.customer_id
  LEFT JOIN users u ON u.id = c.user_id
  LEFT JOIN users du ON du.id = o.deliverer_id
`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "1,2,3" | [1,2,3] -> [1,2,3] (solo enteros positivos) */
const parseIdList = (value) => {
  if (value === undefined || value === null || value === '') return [];
  const raw = Array.isArray(value) ? value : String(value).split(',');
  return [...new Set(raw.map(v => parseInt(v, 10)).filter(n => Number.isInteger(n) && n > 0))];
};

/**
 * Normaliza los filtros recibidos por query string.
 * Filtros del pedido: cliente, fechas, estado, estado de pago, repartidor, búsqueda.
 * Filtros de línea:   productos (varios) y tipo de venta (completo / recarga / normal).
 */
const normalizeFilters = (query = {}) => {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 500);
  const saleType = String(query.sale_type || '').toUpperCase();

  return {
    page,
    limit,
    customer_id: parseInt(query.customer_id, 10) || null,
    deliverer_id: parseInt(query.deliverer_id, 10) || null,
    product_ids: parseIdList(query.product_ids),
    sale_type: SALE_TYPES.includes(saleType) ? saleType : null,
    date_from: DATE_RE.test(query.date_from || '') ? query.date_from : null,
    date_to: DATE_RE.test(query.date_to || '') ? query.date_to : null,
    order_status: query.order_status ? String(query.order_status).toUpperCase() : null,
    payment_status: ['paid', 'pending'].includes(query.payment_status) ? query.payment_status : null,
    search: query.search ? String(query.search).trim() : null
  };
};

/**
 * Construye el WHERE de pedidos y la condición de línea (productos / tipo de venta)
 * con un único arreglo de parámetros, para reutilizarlos en listado, totales y exportación.
 *
 * @returns {{ orderWhere: string, lineMatch: string|null, params: any[], add: Function }}
 *   orderWhere: condiciones del pedido (sin filtros de línea)
 *   lineMatch:  condición booleana sobre una línea (alias od / p), null si no hay filtros de línea
 */
/** Dónde busca el historial de ventas: pedido + cliente (igual que Clientes) + repartidor */
const SALES_SEARCH_HAYSTACK_SQL = searchHaystackSql(
  'o.order_number', customerSearchColumns('u', 'c'), 'du.full_name', 'o.delivery_address'
);

const buildFilters = (filters) => {
  const params = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  const conditions = [`o.status != 0`, `o.order_status != 'DELETED'`];

  if (filters.customer_id) conditions.push(`o.customer_id = ${add(filters.customer_id)}`);
  if (filters.deliverer_id) conditions.push(`o.deliverer_id = ${add(filters.deliverer_id)}`);
  if (filters.date_from) conditions.push(`${LIMA_ORDER_DATE_SQL} >= ${add(filters.date_from)}::date`);
  if (filters.date_to) conditions.push(`${LIMA_ORDER_DATE_SQL} <= ${add(filters.date_to)}::date`);
  if (filters.order_status) conditions.push(`o.order_status = ${add(filters.order_status)}`);

  // Estado de pago: pagado = entregado; pendiente = aún no entregado ni cancelado
  if (filters.payment_status === 'paid') {
    conditions.push(`o.order_status = 'ENTREGADO'`);
  } else if (filters.payment_status === 'pending') {
    conditions.push(`o.order_status NOT IN ('ENTREGADO', 'CANCELADO')`);
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  conditions.push(...searchConditions(filters.search, add, SALES_SEARCH_HAYSTACK_SQL));

  const lineConditions = [];
  if (filters.product_ids.length > 0) {
    lineConditions.push(`od.product_id = ANY(${add(filters.product_ids)}::int[])`);
  }
  if (filters.sale_type) {
    lineConditions.push(`${saleTypeSql('od', 'p')} = ${add(filters.sale_type)}`);
  }

  return {
    orderWhere: conditions.join(' AND '),
    lineMatch: lineConditions.length > 0 ? lineConditions.join(' AND ') : null,
    params,
    add
  };
};

/** EXISTS: el pedido tiene al menos una línea que cumple los filtros de línea */
const lineExistsSql = (lineMatch) => `EXISTS (
  SELECT 1 FROM order_details od
  JOIN products p ON p.id = od.product_id
  WHERE od.order_id = o.id AND od.status = 1 AND ${lineMatch}
)`;

/** Líneas del pedido como JSON (marca las que cumplen los filtros de producto / tipo) */
const itemsJsonSql = (lineMatch) => `
  COALESCE((
    SELECT json_agg(json_build_object(
      'id', od.id,
      'product_id', od.product_id,
      'product_code', p.code,
      'product_name', p.name,
      'product_type', p.product_type,
      'brand_name', b.name,
      'sale_type', ${saleTypeSql('od', 'p')},
      'quantity', od.quantity,
      'unit_price', ${lineUnitPriceSql('od')},
      'total', ${lineTotalSql('od')},
      'matched', ${lineMatch ? `(${lineMatch})` : 'true'}
    ) ORDER BY od.id)
    FROM order_details od
    JOIN products p ON p.id = od.product_id
    LEFT JOIN brands b ON b.id = p.brand_id
    WHERE od.order_id = o.id AND od.status = 1
  ), '[]'::json)`;

/* ============================================================
   LISTADO
   ============================================================ */

/**
 * Historial de ventas paginado: un registro por pedido con el detalle de sus productos.
 * Con `paginate = false` devuelve todos los registros (exportación).
 */
const getHistory = async (rawFilters = {}, { paginate = true } = {}) => {
  const filters = normalizeFilters(rawFilters);
  const { orderWhere, lineMatch, params, add } = buildFilters(filters);
  const where = lineMatch ? `${orderWhere} AND ${lineExistsSql(lineMatch)}` : orderWhere;

  const countParams = [...params];
  const countResult = await pool.query(
    `SELECT COUNT(*) FROM orders o ${ORDER_JOINS} WHERE ${where}`,
    countParams
  );
  const total = parseInt(countResult.rows[0].count, 10);

  let pageSql = '';
  if (paginate) {
    pageSql = `LIMIT ${add(filters.limit)} OFFSET ${add((filters.page - 1) * filters.limit)}`;
  }

  const result = await pool.query(`
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.order_datetime,
      o.delivery_datetime,
      o.subtotal,
      o.discount,
      o.ganagas_balance_used,
      o.total,
      o.payment_method,
      o.actual_payment_method,
      o.mixed_payment_details,
      o.is_credit,
      CASE
        WHEN o.order_status = 'ENTREGADO' THEN 'paid'
        WHEN o.order_status = 'CANCELADO' THEN 'cancelled'
        ELSE 'pending'
      END AS payment_status,
      o.customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.dni AS customer_dni,
      c.district AS customer_district,
      o.delivery_address,
      o.deliverer_id,
      du.full_name AS deliverer_name,
      ${CREDIT_STATUS_COLUMNS},
      ${itemsJsonSql(lineMatch)} AS items
    FROM orders o
    ${ORDER_JOINS}
    ${CREDIT_STATUS_JOIN}
    WHERE ${where}
    ORDER BY o.order_datetime DESC, o.id DESC
    ${pageSql}
  `, params);

  return {
    data: result.rows,
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit)
    }
  };
};

/* ============================================================
   TOTALES (tarjetas) Y RESUMEN DEL CLIENTE
   ============================================================ */

/**
 * Totales del historial según los filtros.
 *
 * - Conjunto contabilizado: si no se filtra por estado del pedido ni de pago, solo se
 *   cuentan los pedidos ENTREGADOS (compras realizadas); si se filtra, los del filtro.
 * - Tarjetas generales (unidades, pedidos, monto): todos los productos de los pedidos
 *   contabilizados (no dependen del filtro de producto / tipo de venta).
 * - Tarjetas del filtro de línea: solo las líneas que cumplen producto / tipo de venta.
 * - Con cliente seleccionado: datos del cliente y la duración entre su compra anterior
 *   y su última compra (respetando también los filtros de producto / tipo de venta).
 */
const getStats = async (rawFilters = {}) => {
  const filters = normalizeFilters(rawFilters);
  const { orderWhere, lineMatch, params } = buildFilters(filters);
  const scopedByStatus = Boolean(filters.order_status || filters.payment_status);
  const countedSql = scopedByStatus ? 'true' : `b.order_status = 'ENTREGADO'`;
  const matchSql = lineMatch ? `(${lineMatch})` : 'true';

  const statsResult = await pool.query(`
    WITH base AS (
      SELECT o.id, o.order_status, o.total, o.order_datetime
      FROM orders o
      ${ORDER_JOINS}
      WHERE ${orderWhere}
    ),
    counted AS (
      SELECT b.* FROM base b WHERE ${countedSql}
    ),
    lines AS (
      SELECT
        od.order_id,
        od.quantity,
        ${lineTotalSql('od')} AS line_total,
        ${matchSql} AS matched
      FROM order_details od
      JOIN products p ON p.id = od.product_id
      WHERE od.status = 1 AND od.order_id IN (SELECT id FROM counted)
    )
    SELECT
      (SELECT COUNT(*) FROM base) AS total_orders,
      (SELECT COUNT(*) FROM base WHERE order_status = 'CANCELADO') AS cancelled_orders,
      (SELECT COUNT(*) FROM counted) AS orders_count,
      (SELECT COALESCE(SUM(total), 0) FROM counted) AS amount,
      (SELECT COALESCE(SUM(quantity), 0) FROM lines) AS units,
      (SELECT COALESCE(SUM(quantity), 0) FROM lines WHERE matched) AS filtered_units,
      (SELECT COALESCE(SUM(line_total), 0) FROM lines WHERE matched) AS filtered_amount,
      (SELECT COUNT(DISTINCT order_id) FROM lines WHERE matched) AS filtered_orders,
      (SELECT COALESCE(SUM(c2.total), 0) FROM counted c2
        WHERE EXISTS (SELECT 1 FROM lines l WHERE l.order_id = c2.id AND l.matched)) AS filtered_orders_amount
  `, params);

  const row = statsResult.rows[0] || {};
  const ordersCount = parseInt(row.orders_count, 10) || 0;
  const amount = parseFloat(row.amount) || 0;

  const stats = {
    scope: scopedByStatus ? 'FILTER' : 'DELIVERED',
    has_line_filter: Boolean(lineMatch),
    total_orders: parseInt(row.total_orders, 10) || 0,
    cancelled_orders: parseInt(row.cancelled_orders, 10) || 0,
    orders_count: ordersCount,
    amount,
    units: parseFloat(row.units) || 0,
    average: ordersCount > 0 ? amount / ordersCount : 0,
    filtered: {
      units: parseFloat(row.filtered_units) || 0,
      amount: parseFloat(row.filtered_amount) || 0,
      orders: parseInt(row.filtered_orders, 10) || 0,
      orders_amount: parseFloat(row.filtered_orders_amount) || 0
    },
    customer: null
  };

  if (filters.customer_id) {
    stats.customer = await getCustomerSummary(filters, { orderWhere, lineMatch, params, scopedByStatus });
  }

  return stats;
};

/**
 * Datos del cliente seleccionado + última compra, compra anterior y la duración entre ambas.
 */
const getCustomerSummary = async (filters, { orderWhere, lineMatch, params, scopedByStatus }) => {
  const customerResult = await pool.query(`
    SELECT
      c.id,
      u.full_name,
      u.phone,
      u.email,
      c.dni,
      c.customer_type,
      c.address,
      c.district,
      c.reference,
      c.status,
      c.pending_debt,
      c.loyalty_level,
      COALESCE(c.date_time_registration, c.first_purchase_date) AS customer_since
    FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE c.id = $1
  `, [filters.customer_id]);

  const customer = customerResult.rows[0];
  if (!customer) return null;

  const purchasesResult = await pool.query(`
    SELECT DISTINCT ${LIMA_ORDER_DATE_SQL} AS purchase_date
    FROM orders o
    ${ORDER_JOINS}
    WHERE ${orderWhere}
      ${scopedByStatus ? '' : `AND o.order_status = 'ENTREGADO'`}
      ${lineMatch ? `AND ${lineExistsSql(lineMatch)}` : ''}
    ORDER BY purchase_date DESC
    LIMIT 2
  `, params);

  const toIsoDate = (value) => {
    if (!value) return null;
    if (value instanceof Date) {
      const y = value.getFullYear();
      const m = String(value.getMonth() + 1).padStart(2, '0');
      const d = String(value.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return String(value).slice(0, 10);
  };

  const [last, previous] = purchasesResult.rows.map(r => toIsoDate(r.purchase_date));
  const todayLima = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  const daysBetween = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

  return {
    ...customer,
    last_purchase_date: last || null,
    previous_purchase_date: previous || null,
    days_between_purchases: last && previous ? daysBetween(last, previous) : null,
    days_since_last_purchase: last ? daysBetween(todayLima, last) : null
  };
};

/* ============================================================
   RESUMEN GENERAL (compatibilidad) Y DETALLE
   ============================================================ */

/**
 * Obtener resumen de cobros por período
 */
const getSummary = async (filters = {}) => {
  const { date_from, date_to, deliverer_id, payment_method } = filters;

  let query = `
    SELECT
      COUNT(*) as total_orders,
      COUNT(CASE WHEN order_status = 'ENTREGADO' THEN 1 END) as delivered_orders,
      COUNT(CASE WHEN order_status = 'CANCELADO' THEN 1 END) as cancelled_orders,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN total ELSE 0 END), 0) as total_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN subtotal ELSE 0 END), 0) as total_subtotal,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN discount ELSE 0 END), 0) as total_discount,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' THEN ganagas_balance_used ELSE 0 END), 0) as total_ganagas_used,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'EFECTIVO' THEN total ELSE 0 END), 0) as cash_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'YAPE' THEN total ELSE 0 END), 0) as yape_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'PLIN' THEN total ELSE 0 END), 0) as plin_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND payment_method = 'TRANSFERENCIA' THEN total ELSE 0 END), 0) as transfer_sales,
      COALESCE(SUM(CASE WHEN order_status = 'ENTREGADO' AND is_credit = true THEN total ELSE 0 END), 0) as credit_sales,
      COUNT(CASE WHEN order_status = 'ENTREGADO' AND is_credit = true THEN 1 END) as credit_orders
    FROM orders
    WHERE status = 1
  `;
  const params = [];
  let paramIndex = 1;

  if (date_from) {
    query += ` AND DATE(order_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND DATE(order_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (deliverer_id) {
    query += ` AND deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  if (payment_method) {
    query += ` AND payment_method = $${paramIndex++}`;
    params.push(payment_method);
  }

  const result = await pool.query(query, params);
  return result.rows[0];
};

/**
 * Obtener detalle de una venta (pedido) con sus items
 */
const getDetailById = async (orderId) => {
  const orderQuery = `
    SELECT
      o.id,
      o.order_number,
      o.order_status,
      o.order_datetime,
      o.confirmation_datetime,
      o.assignment_datetime,
      o.in_transit_datetime,
      o.delivery_datetime,
      o.subtotal,
      o.discount,
      o.ganagas_balance_used,
      o.total,
      o.payment_method,
      o.amount_paid,
      o.change_amount,
      o.is_credit,
      c.id as customer_id,
      u.full_name as customer_name,
      u.phone as customer_phone,
      u.email as customer_email,
      cust.dni as customer_dni,
      cust.customer_type,
      cust.address as customer_address,
      o.deliverer_id,
      d.full_name as deliverer_name,
      d.phone as deliverer_phone,
      o.delivery_address,
      o.delivery_reference,
      o.notes
    FROM orders o
    JOIN customers cust ON o.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users d ON o.deliverer_id = d.id
    WHERE o.id = $1 AND o.status = 1
  `;

  const detailsQuery = `
    SELECT
      od.id,
      od.product_id,
      p.code as product_code,
      p.name as product_name,
      p.product_type,
      p.balloon_type,
      b.name as brand_name,
      od.quantity,
      od.unit_price,
      od.subtotal,
      od.is_exchange,
      od.empty_received,
      od.notes
    FROM order_details od
    JOIN products p ON od.product_id = p.id
    JOIN brands b ON p.brand_id = b.id
    WHERE od.order_id = $1 AND od.status = 1
    ORDER BY od.id ASC
  `;

  const orderResult = await pool.query(orderQuery, [orderId]);
  if (!orderResult.rows[0]) {
    return null;
  }

  const detailsResult = await pool.query(detailsQuery, [orderId]);

  return {
    ...orderResult.rows[0],
    items: detailsResult.rows
  };
};

/* ============================================================
   EXPORTACIÓN
   ============================================================ */

const SALE_TYPE_LABELS = {
  COMPLETO: 'Completo (con envase)',
  RECARGA: 'Recarga / Intercambio',
  NORMAL: 'Normal'
};

const ORDER_STATUS_LABELS = {
  PENDIENTE: 'Pendiente',
  CONFIRMADO: 'Confirmado',
  ASIGNADO: 'Asignado',
  EN_CAMINO: 'En camino',
  ENTREGADO: 'Entregado',
  CANCELADO: 'Cancelado'
};

const PAYMENT_LABELS = {
  PENDIENTE: 'Pendiente',
  EFECTIVO: 'Efectivo',
  YAPE: 'Yape',
  PLIN: 'Plin',
  TRANSFERENCIA: 'Transferencia',
  CREDITO: 'Crédito',
  FISE: 'FISE',
  VALE_FISE: 'Vale FISE',
  MIXTO: 'Mixto'
};

const formatLimaDateTime = (value) => {
  if (!value) return '';
  return new Date(value).toLocaleString('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
};

const toNumber = (value) => Math.round((parseFloat(value) || 0) * 100) / 100;

/**
 * Datos para exportar a Excel: un registro por pedido con los mismos filtros del listado.
 * Cuando hay filtro de producto / tipo de venta, las columnas de producto solo
 * consideran las líneas que cumplen el filtro.
 */
const getExportData = async (rawFilters = {}) => {
  const { data } = await getHistory(rawFilters, { paginate: false });

  return data.map(order => {
    const items = (order.items || []).filter(item => item.matched);
    const method = order.actual_payment_method || order.payment_method;
    const effectiveMethod = order.is_credit && (!method || method === 'PENDIENTE') ? 'CREDITO' : method;

    let paymentDetail = '';
    if (effectiveMethod === 'MIXTO' && order.mixed_payment_details) {
      try {
        const details = typeof order.mixed_payment_details === 'string'
          ? JSON.parse(order.mixed_payment_details)
          : order.mixed_payment_details;
        if (Array.isArray(details)) {
          paymentDetail = details
            .map(d => `${PAYMENT_LABELS[d.method] || d.method}: S/ ${toNumber(d.amount).toFixed(2)}`)
            .join(' + ');
        }
      } catch {
        paymentDetail = '';
      }
    }

    return {
      'Nro Pedido': order.order_number,
      'Fecha Pedido': formatLimaDateTime(order.order_datetime),
      'Fecha Entrega': formatLimaDateTime(order.delivery_datetime),
      'Cliente': order.customer_name || '',
      'DNI': order.customer_dni || '',
      'Teléfono': order.customer_phone || '',
      'Productos': items.map(i => `${i.product_name} x${toNumber(i.quantity)}`).join('; '),
      'Marcas': [...new Set(items.map(i => i.brand_name).filter(Boolean))].join(', '),
      'Tipo de Venta': [...new Set(items.map(i => SALE_TYPE_LABELS[i.sale_type] || i.sale_type))].join(', '),
      'Cantidad': toNumber(items.reduce((sum, i) => sum + (parseFloat(i.quantity) || 0), 0)),
      'Precio Unit.': items.length === 1 ? toNumber(items[0].unit_price) : '',
      'Total Productos': toNumber(items.reduce((sum, i) => sum + (parseFloat(i.total) || 0), 0)),
      'Descuento': toNumber(order.discount),
      'Ganagas Usados': toNumber(order.ganagas_balance_used),
      'Total Pedido': toNumber(order.total),
      'Estado': ORDER_STATUS_LABELS[order.order_status] || order.order_status,
      'Forma de Pago': PAYMENT_LABELS[effectiveMethod] || effectiveMethod || '',
      'Detalle Pago Mixto': paymentDetail,
      'Es Crédito': order.is_credit ? 'SI' : 'NO',
      'Repartidor': order.deliverer_name || '',
      'Dirección': order.delivery_address || ''
    };
  });
};

module.exports = {
  SALE_TYPES,
  normalizeFilters,
  getHistory,
  getStats,
  getSummary,
  getDetailById,
  getExportData
};
