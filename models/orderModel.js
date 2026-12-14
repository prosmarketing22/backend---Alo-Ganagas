const pool = require('../config/db');
const compensacionService = require('../services/compensacionService');
const notificationService = require('../services/notificationService');
const inventoryService = require('../services/inventoryService');
const orderPaymentModel = require('./orderPaymentModel');
const cashRegisterModel = require('./cashRegisterModel');
const customerCreditModel = require('./customerCreditModel');
const creditRiskService = require('../services/creditRiskService');
const emptyContainerStockModel = require('./emptyContainerStockModel');
const appPaymentModel = require('./appPaymentModel');
const { normalizeSql, searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');
const { isUnitProductType } = require('../utils/productTypes');

/** Dónde busca el listado de pedidos: pedido + cliente (igual que Clientes) + repartidor */
const ORDER_SEARCH_HAYSTACK_SQL = searchHaystackSql(
  'o.order_number',
  customerSearchColumns('u', 'c'),
  'du.full_name',
  'o.delivery_address',
  'o.order_status::text',
  'o.payment_method::text',
  'o.actual_payment_method',
  'CAST(o.total AS TEXT)'
);

// Estado de cobro del crédito de cada pedido (FIFO sobre el libro mayor del cliente).
// Compartido con el historial de ventas: ver models/sqlFragments/orderCreditStatus.js
const { CREDIT_STATUS_JOIN, CREDIT_STATUS_COLUMNS } = require('./sqlFragments/orderCreditStatus');
const { ORDER_ORIGIN_JOIN, ORDER_ORIGIN_COLUMNS } = require('./sqlFragments/orderOrigin');
const { appPaymentColumn } = require('./sqlFragments/appPayment');

/**
 * Generar numero de pedido unico
 * Formato: PEDyymmddNNNN
 */
const generateOrderNumber = async () => {
  const now = new Date();
  const year = now.getFullYear().toString().slice(-2);
  const month = (now.getMonth() + 1).toString().padStart(2, '0');
  const day = now.getDate().toString().padStart(2, '0');

  const prefix = `PED${year}${month}${day}`;

  const query = `
    SELECT order_number FROM orders
    WHERE order_number LIKE $1
    ORDER BY order_number DESC LIMIT 1
  `;
  const result = await pool.query(query, [`${prefix}%`]);

  let sequence = 1;
  if (result.rows[0]) {
    const lastNumber = result.rows[0].order_number;
    sequence = parseInt(lastNumber.slice(-4)) + 1;
  }

  return `${prefix}${sequence.toString().padStart(4, '0')}`;
};

// Inicio de mañana en hora de Lima (UTC-5) como timestamptz, para separar
// los pedidos "para despachar hoy" de los programados para otra fecha.
const LIMA_TOMORROW_START_SQL = `((date_trunc('day', NOW() AT TIME ZONE 'America/Lima') + INTERVAL '1 day') AT TIME ZONE 'America/Lima')`;
const OPEN_ORDER_SQL = `o.order_status NOT IN ('ENTREGADO', 'CANCELADO')`;

/**
 * Obtener todos los pedidos con paginacion y filtros
 *
 * dispatch:
 *  - 'today'     pedidos abiertos para despachar hoy: inmediatos ("lo antes posible")
 *                + programados para hoy o atrasados de días anteriores
 *  - 'scheduled' pedidos abiertos programados a partir de mañana (por fecha de entrega)
 * schedule_type: 'scheduled' | 'immediate'
 */
const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    order_status,
    payment_status,
    customer_id,
    deliverer_id,
    payment_method,
    is_credit,
    date_from,
    date_to,
    search,
    dispatch,
    schedule_type
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE o.status != 0 AND o.order_status != 'DELETED'`;
  const params = [];
  let paramIndex = 1;

  if (order_status) {
    whereClause += ` AND o.order_status = $${paramIndex++}`;
    params.push(order_status);
  }

  // Filtro por estado de pago (pagado = ENTREGADO, pendiente = no entregado)
  if (payment_status === 'paid') {
    whereClause += ` AND o.order_status = 'ENTREGADO'`;
  } else if (payment_status === 'pending') {
    whereClause += ` AND o.order_status NOT IN ('ENTREGADO', 'CANCELADO')`;
  }

  if (customer_id) {
    whereClause += ` AND o.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (deliverer_id) {
    whereClause += ` AND o.deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  if (payment_method) {
    whereClause += ` AND o.payment_method = $${paramIndex++}`;
    params.push(payment_method);
  }

  if (is_credit !== undefined) {
    whereClause += ` AND o.is_credit = $${paramIndex++}`;
    params.push(is_credit);
  }

  if (date_from) {
    whereClause += ` AND o.order_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND o.order_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Orden por defecto: los más recientes primero
  let orderBy = 'o.order_datetime DESC';

  if (dispatch === 'today') {
    whereClause += ` AND ${OPEN_ORDER_SQL} AND (o.scheduled_at IS NULL OR o.scheduled_at < ${LIMA_TOMORROW_START_SQL})`;
    // Programados primero (por hora de entrega) y luego inmediatos (el que más espera primero)
    orderBy = 'o.scheduled_at ASC NULLS LAST, o.order_datetime ASC';
  } else if (dispatch === 'scheduled') {
    whereClause += ` AND ${OPEN_ORDER_SQL} AND o.scheduled_at >= ${LIMA_TOMORROW_START_SQL}`;
    orderBy = 'o.scheduled_at ASC, o.order_datetime ASC';
  }

  if (schedule_type === 'scheduled') {
    whereClause += ` AND o.scheduled_at IS NOT NULL`;
  } else if (schedule_type === 'immediate') {
    whereClause += ` AND o.scheduled_at IS NULL`;
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes.
  // Cada palabra puede estar en el pedido, el cliente, el repartidor o algún producto.
  if (search) {
    const addParam = (value) => {
      params.push(value);
      return `$${paramIndex++}`;
    };
    searchConditions(search, addParam, (term) => `(
      ${ORDER_SEARCH_HAYSTACK_SQL} LIKE ${term}
      OR EXISTS (
        SELECT 1 FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1
        AND ${normalizeSql('p.name')} LIKE ${term}
      )
    )`).forEach((condition) => {
      whereClause += ` AND ${condition}`;
    });
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    LEFT JOIN users du ON o.deliverer_id = du.id
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      o.id, o.order_number, o.customer_id, o.deliverer_id,
      o.order_status, o.delivery_address, o.delivery_reference,
      o.latitude, o.longitude, o.subtotal, o.discount,
      o.ganagas_balance_used, o.total, o.payment_method,
      o.actual_payment_method,
      o.amount_paid, o.change_amount, o.is_credit,
      o.order_datetime, o.scheduled_at, o.confirmation_datetime, o.assignment_datetime,
      o.in_transit_datetime, o.delivery_datetime, o.notes, o.status,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.address AS customer_address,
      c.district AS customer_district,
      du.full_name AS deliverer_name,
      ${ORDER_ORIGIN_COLUMNS},
      ${appPaymentColumn('o')},
      ${CREDIT_STATUS_COLUMNS}
    FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    LEFT JOIN users du ON o.deliverer_id = du.id
    ${ORDER_ORIGIN_JOIN}
    ${CREDIT_STATUS_JOIN}
    ${whereClause}
    ORDER BY ${orderBy}
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Calendario de pedidos programados entre dos fechas de Lima (inclusive).
 * Incluye todos los estados (menos eliminados) y el resumen de productos.
 * @param {string} from 'YYYY-MM-DD'
 * @param {string} to   'YYYY-MM-DD'
 */
const getCalendar = async (from, to) => {
  const result = await pool.query(`
    SELECT
      o.id, o.order_number, o.order_status, o.scheduled_at, o.order_datetime,
      o.total, o.payment_method, o.actual_payment_method, o.is_credit,
      o.notes, o.delivery_address, o.delivery_reference, o.deliverer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.district AS customer_district,
      du.full_name AS deliverer_name,
      ${ORDER_ORIGIN_COLUMNS},
      ${appPaymentColumn('o')},
      COALESCE((
        SELECT json_agg(json_build_object('name', p.name, 'quantity', od.quantity) ORDER BY od.id)
        FROM order_details od
        JOIN products p ON p.id = od.product_id
        WHERE od.order_id = o.id AND od.status = 1
      ), '[]'::json) AS items
    FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    LEFT JOIN users du ON o.deliverer_id = du.id
    ${ORDER_ORIGIN_JOIN}
    WHERE o.status != 0
      AND o.order_status != 'DELETED'
      AND o.scheduled_at IS NOT NULL
      AND o.scheduled_at >= ($1::date::timestamp AT TIME ZONE 'America/Lima')
      AND o.scheduled_at < (($2::date + 1)::timestamp AT TIME ZONE 'America/Lima')
    ORDER BY o.scheduled_at ASC, o.id ASC
  `, [from, to]);
  return result.rows;
};

/**
 * Conteos para la agenda de despacho del panel (pedidos abiertos):
 * hoy (inmediatos + programados para hoy + atrasados) y próximos días.
 */
const getDispatchCounts = async () => {
  // "Atrasado" = programado cuya hora ya pasó y aún no sale a reparto
  const lateSql = `(o.scheduled_at < NOW() AND o.order_status <> 'EN_CAMINO')`;
  const result = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE o.scheduled_at IS NULL OR o.scheduled_at < ${LIMA_TOMORROW_START_SQL}) AS today,
      COUNT(*) FILTER (WHERE o.scheduled_at IS NULL) AS immediate,
      COUNT(*) FILTER (WHERE o.scheduled_at < ${LIMA_TOMORROW_START_SQL} AND NOT ${lateSql}) AS scheduled_today,
      COUNT(*) FILTER (WHERE ${lateSql}) AS overdue,
      COUNT(*) FILTER (WHERE o.scheduled_at >= ${LIMA_TOMORROW_START_SQL}) AS upcoming
    FROM orders o
    WHERE o.status != 0 AND o.order_status != 'DELETED' AND ${OPEN_ORDER_SQL}
  `);
  const row = result.rows[0] || {};
  return {
    today: parseInt(row.today || 0),
    immediate: parseInt(row.immediate || 0),
    scheduled_today: parseInt(row.scheduled_today || 0),
    overdue: parseInt(row.overdue || 0),
    upcoming: parseInt(row.upcoming || 0)
  };
};

/**
 * Obtener pedido por ID con detalles
 */
const getById = async (id) => {
  const orderQuery = `
    SELECT
      o.*,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      u.email AS customer_email,
      c.dni AS customer_dni,
      c.ganagas_balance,
      c.pending_debt,
      c.credit_limit,
      c.payment_behavior AS customer_payment_behavior,
      c.risk_reason AS customer_risk_reason,
      du.full_name AS deliverer_name,
      du.phone AS deliverer_phone,
      ${ORDER_ORIGIN_COLUMNS},
      ${appPaymentColumn('o')},
      ${CREDIT_STATUS_COLUMNS}
    FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    LEFT JOIN users du ON o.deliverer_id = du.id
    ${ORDER_ORIGIN_JOIN}
    ${CREDIT_STATUS_JOIN}
    WHERE o.id = $1
  `;
  const orderResult = await pool.query(orderQuery, [id]);
  const order = orderResult.rows[0];

  if (!order) return null;

  // Get order details (including container info)
  const detailsQuery = `
    SELECT
      od.*,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.image_path,
      p.is_exchangeable,
      p.container_price AS current_container_price
    FROM order_details od
    JOIN products p ON od.product_id = p.id
    WHERE od.order_id = $1 AND od.status = 1
    ORDER BY od.id
  `;
  const detailsResult = await pool.query(detailsQuery, [id]);

  // Get order payments
  const payments = await orderPaymentModel.getByOrderId(id);

  // Get customer pending loans (deuda de envases)
  const loansQuery = `
    SELECT
      cl.product_id,
      p.name AS product_name,
      p.product_type,
      cl.container_type,
      (cl.quantity - cl.quantity_returned) AS quantity_pending
    FROM customer_loans cl
    LEFT JOIN products p ON cl.product_id = p.id
    WHERE cl.customer_id = $1
      AND cl.debt_type = 'NOS_DEBEN'
      AND cl.status IN (1, 2)
      AND (cl.quantity - cl.quantity_returned) > 0
  `;
  const loansResult = await pool.query(loansQuery, [order.customer_id]);

  return {
    ...order,
    details: detailsResult.rows,
    payments: payments,
    customer_pending_loans: loansResult.rows
  };
};

/**
 * Crear pedido con detalles
 * Soporta selección de almacén por producto (warehouse_id en cada detalle)
 */
const create = async (data, userId) => {
  const {
    customer_id,
    delivery_address,
    delivery_reference,
    latitude,
    longitude,
    payment_method = 'PENDIENTE',
    discount = 0,
    use_ganagas_balance = false,
    ganagas_amount = 0,
    details,
    voucher_path = null,
    // "Programar Pedido" desde Gerencia/Base (Date ya validado contra el horario); null = inmediato
    scheduled_at = null
  } = data;

  let notes = data.notes || null;

  if (!details || details.length === 0) {
    throw new Error('El pedido debe tener al menos un producto');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Get customer info
    const customerQuery = `
      SELECT c.*, u.full_name, u.phone FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `;
    const customerResult = await client.query(customerQuery, [customer_id]);
    const customer = customerResult.rows[0];

    if (!customer) {
      throw new Error('Cliente no encontrado');
    }

    // Obtener almacén principal como fallback
    const mainWarehouseQuery = await client.query(
      "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
    );
    const mainWarehouseId = mainWarehouseQuery.rows[0]?.id;

    if (!mainWarehouseId) {
      throw new Error('No existe un almacén principal configurado. Configure un almacén como principal antes de procesar ventas.');
    }

    const order_number = await generateOrderNumber();

    // Calculate totals with prices
    let subtotal = 0;
    const detailsWithPrices = [];

    for (const item of details) {
      // Usar el warehouse_id del item si está especificado, sino usar el almacén principal
      const itemWarehouseId = item.warehouse_id || mainWarehouseId;

      // Validar que el almacén existe y está activo
      const warehouseCheck = await client.query(
        "SELECT id, name FROM warehouses WHERE id = $1 AND status = 'active'",
        [itemWarehouseId]
      );
      if (warehouseCheck.rows.length === 0) {
        throw new Error(`Almacén con ID ${itemWarehouseId} no encontrado o inactivo`);
      }
      const warehouseName = warehouseCheck.rows[0].name;

      // Get product price, cost, container price and STOCK (check special price first)
      const priceQuery = `
        SELECT
          p.sale_price,
          p.cost,
          p.container_price,
          p.product_type,
          p.name AS product_name,
          pws.available_stock AS warehouse_stock,
          sp.price AS special_price
        FROM products p
        LEFT JOIN product_warehouse_stock pws ON pws.product_id = p.id AND pws.warehouse_id = $3
        LEFT JOIN special_prices sp ON sp.product_id = p.id
          AND sp.customer_id = $1 AND sp.status = 'active'
        WHERE p.id = $2 AND p.status = 'active'
      `;
      const priceResult = await client.query(priceQuery, [customer_id, item.product_id, itemWarehouseId]);
      const priceData = priceResult.rows[0];

      if (!priceData) {
        throw new Error(`Producto con ID ${item.product_id} no encontrado o inactivo`);
      }

      // Validar stock disponible ANTES de crear el pedido
      const availableStock = parseFloat(priceData.warehouse_stock) || 0;
      if (availableStock < item.quantity) {
        throw new Error(`Stock insuficiente para "${priceData.product_name}" en almacén "${warehouseName}". Disponible: ${availableStock}, Solicitado: ${item.quantity}`);
      }

      const unitPrice = parseFloat(priceData.special_price || priceData.sale_price);
      const unitCost = parseFloat(priceData.cost) || 0;
      const itemSubtotal = unitPrice * item.quantity;
      const itemProfit = (unitPrice - unitCost) * item.quantity;
      subtotal += itemSubtotal;

      // Procesar venta con envase incluido
      let containerPrice = null;
      let containerSubtotal = 0;
      let includesContainer = item.includes_container || false;
      let isExchange = item.is_exchange || false;

      if (includesContainer) {
        // Validar que el producto tenga precio de envase configurado
        if (!priceData.container_price || parseFloat(priceData.container_price) <= 0) {
          throw new Error(`El producto "${priceData.product_type}" no tiene precio de envase configurado`);
        }
        containerPrice = parseFloat(priceData.container_price);
        containerSubtotal = containerPrice * item.quantity;
        subtotal += containerSubtotal;
        // Si vende con envase, NO es intercambio (exclusión mutua)
        isExchange = false;
      }

      detailsWithPrices.push({
        ...item,
        warehouse_id: itemWarehouseId,
        unit_price: unitPrice,
        unit_cost: unitCost,
        subtotal: itemSubtotal,
        profit: itemProfit,
        includes_container: includesContainer,
        container_price: containerPrice,
        container_subtotal: containerSubtotal,
        is_exchange: isExchange,
        product_type: priceData.product_type,
        product_name: priceData.product_name
      });
    }

    // Generar nota automática para productos vendidos con envase (sin devolución)
    const productsWithContainer = detailsWithPrices.filter(d => d.includes_container);
    if (productsWithContainer.length > 0) {
      const containerNote = productsWithContainer
        .map(d => `${d.product_name} (x${d.quantity})`)
        .join(', ');
      const autoNote = `[VENTA CON ENVASE] ${containerNote} - Cliente compra envase nuevo, no requiere devolución de envase vacío.`;
      notes = notes ? `${notes} | ${autoNote}` : autoNote;
    }

    // Validate GANAGAS balance usage
    let ganagasUsed = 0;
    if (use_ganagas_balance && ganagas_amount > 0) {
      const minBalance = await getConfigValue(client, 'MINIMO_USO_SALDO');
      const minBalanceNum = parseFloat(minBalance) || 5;

      // Validar que el cliente tenga saldo suficiente
      if (parseFloat(customer.ganagas_balance) < minBalanceNum) {
        throw new Error(`Saldo minimo para usar: S/${minBalanceNum.toFixed(2)}`);
      }

      // Validar que el monto a usar sea >= al minimo
      if (parseFloat(ganagas_amount) < minBalanceNum) {
        throw new Error(`El monto minimo a utilizar es S/${minBalanceNum.toFixed(2)}`);
      }

      if (parseFloat(customer.pending_debt) > 0) {
        throw new Error('No puede usar saldo GANAGAS con deuda pendiente');
      }
      ganagasUsed = Math.min(ganagas_amount, parseFloat(customer.ganagas_balance), subtotal);
    }

    const total = subtotal - discount - ganagasUsed;
    const isCredit = payment_method === 'CREDITO';

    // Validar límite de crédito si es pago a crédito
    if (isCredit) {
      const creditValidation = await customerCreditModel.validateCreditLimit(customer_id, total);
      if (!creditValidation.allowed) {
        throw new Error(creditValidation.reason);
      }
    }

    // Create order - Estado inicial CONFIRMADO (ya no requiere confirmación manual)
    // order_datetime y date_time_register se establecen explícitamente con NOW() para precisión
    const orderQuery = `
      INSERT INTO orders (
        order_number, customer_id, order_status,
        delivery_address, delivery_reference, latitude, longitude,
        subtotal, discount, ganagas_balance_used, total,
        payment_method, is_credit, notes, voucher_path,
        order_datetime, confirmation_datetime, date_time_register,
        status, user_id_register, scheduled_at
      ) VALUES ($1, $2, 'CONFIRMADO', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW(), NOW(), NOW(), 1, $15, $16)
      RETURNING *
    `;
    const orderResult = await client.query(orderQuery, [
      order_number,
      customer_id,
      delivery_address || customer.address,
      delivery_reference || customer.reference,
      latitude || customer.latitude,
      longitude || customer.longitude,
      subtotal,
      discount,
      ganagasUsed,
      total,
      payment_method,
      isCredit,
      notes || null,
      voucher_path,
      userId,
      scheduled_at || null
    ]);

    const order = orderResult.rows[0];

    // Create order details with cost, profit, container info and warehouse_id
    for (const detail of detailsWithPrices) {
      const detailQuery = `
        INSERT INTO order_details (
          order_id, product_id, quantity, unit_price, unit_cost, subtotal, profit,
          is_exchange, includes_container, container_price, container_subtotal,
          warehouse_id, notes, status, user_id_register
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, $14)
      `;
      await client.query(detailQuery, [
        order.id,
        detail.product_id,
        detail.quantity,
        detail.unit_price,
        detail.unit_cost,
        detail.subtotal,
        detail.profit,
        detail.is_exchange,
        detail.includes_container,
        detail.container_price,
        detail.container_subtotal,
        detail.warehouse_id,
        detail.notes || null,
        userId
      ]);

      // DESCONTAR STOCK AL MOMENTO DE CREAR EL PEDIDO
      // Esto reserva el stock del almacén específico seleccionado para cada producto
      // Productos sin envase (ACCESORIO, LIMPIEZA_HOGAR): quantity_full=0 porque es campo
      // Int (solo aplica a envases), el descuento usa el campo quantity (Decimal) directamente
      const isAccesorio = isUnitProductType(detail.product_type);
      await inventoryService.updateStock({
        product_id: detail.product_id,
        warehouse_id: detail.warehouse_id,
        movement_type: 'SALIDA',
        quantity: parseFloat(detail.quantity),
        quantity_full: isAccesorio ? 0 : parseInt(detail.quantity),
        quantity_empty: 0, // Los vacíos se registran al momento de la entrega
        order_id: order.id,
        reason: `Reserva por pedido ${order_number}`
      }, userId, client);
    }

    // Descontar saldo GANAGAS si se usó y registrar movimiento
    if (ganagasUsed > 0) {
      await client.query(
        `UPDATE customers SET ganagas_balance = ganagas_balance - $1 WHERE id = $2`,
        [ganagasUsed, customer_id]
      );

      const previousBalance = parseFloat(customer.ganagas_balance);
      const newBalance = previousBalance - ganagasUsed;

      await client.query(`
        INSERT INTO ganagas_movements (
          customer_id, bonus_type, amount, previous_balance, new_balance,
          order_id, description, status, user_id_register
        ) VALUES ($1, 'USO_SALDO', $2::numeric, $3::numeric, $4::numeric, $5, $6, 1, $7)
      `, [
        customer_id,
        -ganagasUsed,
        previousBalance,
        newBalance,
        order.id,
        `Uso de saldo en pedido ${order_number}`,
        userId
      ]);
    }

    await client.query('COMMIT');

    // Notificar al cliente sobre la creación y confirmación del pedido
    notificationService.notifyOrderStatus(order).catch(err => {
      console.error('Error enviando notificacion de confirmacion:', err);
    });

    // Notificar a usuarios staff (GERENTE, BASE) sobre el nuevo pedido
    notificationService.notifyNewOrderToStaff(order, userId).catch(err => {
      console.error('Error notificando nuevo pedido a staff:', err);
    });

    return {
      ...order,
      details: detailsWithPrices
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Crear pedido desde el portal del cliente
 * NO valida stock, NO descuenta stock, NO asigna warehouse_id
 * El almacén se asigna después cuando el gerente/base prepara el pedido
 */
const createFromPortal = async (data, userId) => {
  const {
    customer_id,
    delivery_address,
    delivery_reference,
    latitude,
    longitude,
    payment_method = 'PENDIENTE',
    discount = 0,
    use_ganagas_balance = false,
    ganagas_amount = 0,
    notes,
    details,
    voucher_path = null,
    scheduled_at = null // Pedido programado (ya validado contra el horario de atención)
  } = data;

  if (!details || details.length === 0) {
    throw new Error('El pedido debe tener al menos un producto');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Get customer info
    const customerQuery = `
      SELECT c.*, u.full_name, u.phone FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.id = $1
    `;
    const customerResult = await client.query(customerQuery, [customer_id]);
    const customer = customerResult.rows[0];

    if (!customer) {
      throw new Error('Cliente no encontrado');
    }

    const order_number = await generateOrderNumber();

    // Calculate totals with prices - SIN validar stock
    let subtotal = 0;
    const detailsWithPrices = [];

    for (const item of details) {
      // Get product price, cost, container price (SIN verificar stock)
      const priceQuery = `
        SELECT
          p.sale_price,
          p.cost,
          p.container_price,
          p.product_type,
          p.name AS product_name,
          sp.price AS special_price
        FROM products p
        LEFT JOIN special_prices sp ON sp.product_id = p.id
          AND sp.customer_id = $1 AND sp.status = 'active'
        WHERE p.id = $2 AND p.status = 'active'
      `;
      const priceResult = await client.query(priceQuery, [customer_id, item.product_id]);
      const priceData = priceResult.rows[0];

      if (!priceData) {
        throw new Error(`Producto con ID ${item.product_id} no encontrado o inactivo`);
      }

      // NO se valida stock - el cliente puede pedir cualquier cantidad

      const unitPrice = parseFloat(priceData.special_price || priceData.sale_price);
      const unitCost = parseFloat(priceData.cost) || 0;
      const itemSubtotal = unitPrice * item.quantity;
      const itemProfit = (unitPrice - unitCost) * item.quantity;
      subtotal += itemSubtotal;

      // Procesar venta con envase incluido
      let containerPrice = null;
      let containerSubtotal = 0;
      let includesContainer = item.includes_container || false;
      let isExchange = item.is_exchange || false;

      if (includesContainer) {
        if (!priceData.container_price || parseFloat(priceData.container_price) <= 0) {
          throw new Error(`El producto "${priceData.product_name}" no tiene precio de envase configurado`);
        }
        containerPrice = parseFloat(priceData.container_price);
        containerSubtotal = containerPrice * item.quantity;
        subtotal += containerSubtotal;
        isExchange = false;
      }

      detailsWithPrices.push({
        ...item,
        warehouse_id: null, // NO se asigna almacén - se asigna después
        unit_price: unitPrice,
        unit_cost: unitCost,
        subtotal: itemSubtotal,
        profit: itemProfit,
        includes_container: includesContainer,
        container_price: containerPrice,
        container_subtotal: containerSubtotal,
        is_exchange: isExchange,
        product_name: priceData.product_name
      });
    }

    // Generar nota automática para productos con envase incluido (sin devolución)
    let orderNotes = notes;
    const productsWithContainer = detailsWithPrices.filter(d => d.includes_container);
    if (productsWithContainer.length > 0) {
      const containerNote = productsWithContainer
        .map(d => `${d.product_name} (x${d.quantity})`)
        .join(', ');
      const autoNote = `[VENTA CON ENVASE] ${containerNote} - Cliente compra envase nuevo, no requiere devolución de envase vacío.`;
      orderNotes = orderNotes ? `${orderNotes} | ${autoNote}` : autoNote;
    }

    // Validate GANAGAS balance usage (portal): el cliente puede usar su saldo como
    // descuento cuando tiene al menos el mínimo configurado (MINIMO_USO_SALDO).
    // Se descuenta hasta cubrir el total del pedido; el resto queda en su saldo.
    let ganagasUsed = 0;
    if (use_ganagas_balance && ganagas_amount > 0) {
      const minBalanceNum = parseFloat(await getConfigValue(client, 'MINIMO_USO_SALDO')) || 5;

      if (parseFloat(customer.ganagas_balance) < minBalanceNum) {
        throw new Error(`Saldo minimo para usar: S/${minBalanceNum.toFixed(2)}`);
      }

      if (parseFloat(customer.pending_debt) > 0) {
        throw new Error('No puede usar saldo GANAGAS con deuda pendiente');
      }
      ganagasUsed = Math.round(
        Math.min(parseFloat(ganagas_amount), parseFloat(customer.ganagas_balance), subtotal - discount) * 100
      ) / 100;
    }

    const total = subtotal - discount - ganagasUsed;
    const isCredit = payment_method === 'CREDITO';

    // Validar límite de crédito si es pago a crédito
    if (isCredit) {
      const creditValidation = await customerCreditModel.validateCreditLimit(customer_id, total);
      if (!creditValidation.allowed) {
        throw new Error(creditValidation.reason);
      }
    }

    // Create order - Estado inicial CONFIRMADO, SIN warehouse asignado
    const orderQuery = `
      INSERT INTO orders (
        order_number, customer_id, order_status,
        delivery_address, delivery_reference, latitude, longitude,
        subtotal, discount, ganagas_balance_used, total,
        payment_method, is_credit, notes, voucher_path,
        order_datetime, confirmation_datetime, date_time_register,
        status, user_id_register, scheduled_at
      ) VALUES ($1, $2, 'CONFIRMADO', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW(), NOW(), NOW(), 1, $15, $16)
      RETURNING *
    `;
    const orderResult = await client.query(orderQuery, [
      order_number,
      customer_id,
      delivery_address || customer.address,
      delivery_reference || customer.reference,
      latitude || customer.latitude,
      longitude || customer.longitude,
      subtotal,
      discount,
      ganagasUsed,
      total,
      payment_method,
      isCredit,
      orderNotes || null,
      voucher_path,
      userId,
      scheduled_at
    ]);

    const order = orderResult.rows[0];

    // Create order details SIN warehouse_id (se asigna después)
    for (const detail of detailsWithPrices) {
      const detailQuery = `
        INSERT INTO order_details (
          order_id, product_id, quantity, unit_price, unit_cost, subtotal, profit,
          is_exchange, includes_container, container_price, container_subtotal,
          warehouse_id, notes, status, user_id_register
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, $14)
      `;
      await client.query(detailQuery, [
        order.id,
        detail.product_id,
        detail.quantity,
        detail.unit_price,
        detail.unit_cost,
        detail.subtotal,
        detail.profit,
        detail.is_exchange,
        detail.includes_container,
        detail.container_price,
        detail.container_subtotal,
        null, // warehouse_id NULL - se asigna después
        detail.notes || null,
        userId
      ]);
    }

    // Descontar saldo GANAGAS si se usó y registrar movimiento
    if (ganagasUsed > 0) {
      await client.query(
        `UPDATE customers SET ganagas_balance = ganagas_balance - $1 WHERE id = $2`,
        [ganagasUsed, customer_id]
      );

      const previousBalance = parseFloat(customer.ganagas_balance);
      const newBalance = previousBalance - ganagasUsed;

      await client.query(`
        INSERT INTO ganagas_movements (
          customer_id, bonus_type, amount, previous_balance, new_balance,
          order_id, description, status, user_id_register
        ) VALUES ($1, 'USO_SALDO', $2::numeric, $3::numeric, $4::numeric, $5, $6, 1, $7)
      `, [
        customer_id,
        -ganagasUsed,
        previousBalance,
        newBalance,
        order.id,
        `Uso de saldo en pedido ${order_number}`,
        userId
      ]);
    }

    await client.query('COMMIT');

    // Notificar al cliente sobre la creación del pedido
    notificationService.notifyOrderStatus(order).catch(err => {
      console.error('Error enviando notificacion de confirmacion:', err);
    });

    // Notificar a usuarios staff (GERENTE, BASE) sobre el nuevo pedido desde portal
    notificationService.notifyNewOrderToStaff(order, userId).catch(err => {
      console.error('Error notificando nuevo pedido a staff:', err);
    });

    return {
      ...order,
      details: detailsWithPrices
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Confirmar pedido (para pedidos antiguos en estado PENDIENTE)
 */
const confirm = async (id, userId) => {
  const query = `
    UPDATE orders
    SET order_status = 'CONFIRMADO',
        confirmation_datetime = NOW(),
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND order_status = 'PENDIENTE'
    RETURNING *
  `;
  const result = await pool.query(query, [id, userId]);

  if (result.rows.length === 0) {
    throw new Error('Pedido no encontrado o no esta en estado PENDIENTE');
  }

  const order = result.rows[0];

  // Notificar al cliente sobre la confirmacion
  notificationService.notifyOrderStatus(order).catch(err => {
    console.error('Error enviando notificacion de confirmacion:', err);
  });

  return order;
};

// Un pago desde la App "En verificación" debe resolverse (confirmar u observar) antes de
// entregarle el pedido a un repartidor: así sabe si cobra o no al entregar.
const APP_PAYMENT_IN_REVIEW_SQL = (alias) => `
  NOT EXISTS (
    SELECT 1 FROM app_payments ap
    WHERE ap.order_id = ${alias}.id AND ap.status = 'EN_VERIFICACION'
  )`;

const hasAppPaymentInReview = async (orderId) => {
  const result = await pool.query(
    "SELECT 1 FROM app_payments WHERE order_id = $1 AND status = 'EN_VERIFICACION' LIMIT 1",
    [orderId]
  );
  return result.rows.length > 0;
};

/**
 * Asignar repartidor
 */
const assign = async (id, delivererId, userId) => {
  // Verify deliverer exists and has correct role
  const delivererQuery = `
    SELECT u.id FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE u.id = $1 AND r.code = 'REPARTIDOR' AND u.status = 'active'
  `;
  const delivererResult = await pool.query(delivererQuery, [delivererId]);

  if (delivererResult.rows.length === 0) {
    throw new Error('Repartidor no valido o inactivo');
  }

  const query = `
    UPDATE orders
    SET deliverer_id = $2,
        order_status = 'ASIGNADO',
        assignment_datetime = NOW(),
        user_id_modification = $3,
        date_time_modification = NOW()
    WHERE id = $1 AND order_status IN ('CONFIRMADO', 'ASIGNADO')
      AND ${APP_PAYMENT_IN_REVIEW_SQL('orders')}
    RETURNING *
  `;
  const result = await pool.query(query, [id, delivererId, userId]);

  if (result.rows.length === 0) {
    if (await hasAppPaymentInReview(id)) {
      throw new Error('El pago desde la App de este pedido está en verificación. Verifícalo (confírmalo u obsérvalo) antes de asignar un repartidor.');
    }
    throw new Error('Pedido no encontrado o no esta en estado valido para asignar');
  }

  const assignedOrder = result.rows[0];

  // Notificar al cliente que su pedido tiene repartidor asignado (push FCM + WebSocket)
  notificationService.notifyOrderAssigned(assignedOrder).catch(err => {
    console.error('Error notificando asignacion de repartidor al cliente:', err);
  });

  // Avisar al repartidor (si otro usuario se lo asignó) para que aparezca en su app al instante
  if (Number(delivererId) !== Number(userId)) {
    notificationService.notifyDelivererAssigned(assignedOrder).catch(err => {
      console.error('Error notificando asignacion al repartidor:', err);
    });
  }

  return assignedOrder;
};

/**
 * Asignar almacén a los detalles del pedido
 * Se usa para pedidos creados desde el portal que no tienen warehouse_id
 * @param {number} orderId - ID del pedido
 * @param {Array} warehouseAssignments - Array de {detail_id, warehouse_id} o {product_id, warehouse_id}
 * @param {number} defaultWarehouseId - Almacén por defecto para productos sin asignación específica
 * @param {number} userId - ID del usuario que realiza la operación
 */
const assignWarehouse = async (orderId, warehouseAssignments = [], defaultWarehouseId, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el pedido existe y está en estado válido
    const orderCheck = await client.query(
      `SELECT id, order_status FROM orders WHERE id = $1 AND status = 1`,
      [orderId]
    );

    if (orderCheck.rows.length === 0) {
      throw new Error('Pedido no encontrado');
    }

    const order = orderCheck.rows[0];
    if (!['CONFIRMADO', 'ASIGNADO'].includes(order.order_status)) {
      throw new Error('El pedido no está en estado válido para asignar almacén');
    }

    // Obtener detalles del pedido
    const detailsResult = await client.query(
      `SELECT od.*, p.name AS product_name
       FROM order_details od
       JOIN products p ON od.product_id = p.id
       WHERE od.order_id = $1 AND od.status = 1`,
      [orderId]
    );

    if (detailsResult.rows.length === 0) {
      throw new Error('El pedido no tiene detalles');
    }

    // Crear mapa de asignaciones
    const assignmentMap = new Map();
    for (const assignment of warehouseAssignments) {
      if (assignment.detail_id) {
        assignmentMap.set(`detail_${assignment.detail_id}`, assignment.warehouse_id);
      }
      if (assignment.product_id) {
        assignmentMap.set(`product_${assignment.product_id}`, assignment.warehouse_id);
      }
    }

    // Obtener almacén principal como fallback si no se especifica defaultWarehouseId
    let fallbackWarehouseId = defaultWarehouseId;
    if (!fallbackWarehouseId) {
      const mainWarehouse = await client.query(
        `SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1`
      );
      fallbackWarehouseId = mainWarehouse.rows[0]?.id;
    }

    if (!fallbackWarehouseId) {
      throw new Error('No se pudo determinar el almacén. Configure un almacén principal o especifique uno.');
    }

    // Asignar warehouse_id a cada detalle
    for (const detail of detailsResult.rows) {
      // Buscar asignación específica: primero por detail_id, luego por product_id
      let warehouseId = assignmentMap.get(`detail_${detail.id}`)
                     || assignmentMap.get(`product_${detail.product_id}`)
                     || fallbackWarehouseId;

      // Verificar que el almacén existe y está activo
      const warehouseCheck = await client.query(
        `SELECT id, name FROM warehouses WHERE id = $1 AND status = 'active'`,
        [warehouseId]
      );

      if (warehouseCheck.rows.length === 0) {
        throw new Error(`Almacén con ID ${warehouseId} no encontrado o inactivo`);
      }

      // Actualizar el detalle con el warehouse_id
      await client.query(
        `UPDATE order_details
         SET warehouse_id = $1,
             user_id_modification = $2,
             date_time_modification = NOW()
         WHERE id = $3`,
        [warehouseId, userId, detail.id]
      );
    }

    await client.query('COMMIT');

    return { success: true, message: 'Almacén asignado correctamente a los detalles del pedido' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Marcar en camino
 * Para pedidos del portal: valida y descuenta stock al marcar en camino
 * Requiere que todos los detalles tengan warehouse_id asignado
 * @param {number} id - ID del pedido
 * @param {number} userId - ID del usuario
 * @param {Array} warehouseAssignments - Array de { detail_id, warehouse_id } para asignar almacenes manualmente
 */
const markInTransit = async (id, userId, warehouseAssignments = null) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el pedido existe y está ASIGNADO
    const orderCheck = await client.query(
      `SELECT o.*, u.full_name AS customer_name
       FROM orders o
       JOIN customers c ON o.customer_id = c.id
       JOIN users u ON c.user_id = u.id
       WHERE o.id = $1 AND o.order_status = 'ASIGNADO' AND o.status = 1`,
      [id]
    );

    if (orderCheck.rows.length === 0) {
      throw new Error('Pedido no encontrado o no está ASIGNADO');
    }

    const order = orderCheck.rows[0];

    // Obtener detalles del pedido con información de almacén
    const detailsResult = await client.query(
      `SELECT od.*, p.name AS product_name, p.product_type, w.name AS warehouse_name,
              pws.available_stock
       FROM order_details od
       JOIN products p ON od.product_id = p.id
       LEFT JOIN warehouses w ON od.warehouse_id = w.id
       LEFT JOIN product_warehouse_stock pws ON pws.product_id = od.product_id AND pws.warehouse_id = od.warehouse_id
       WHERE od.order_id = $1 AND od.status = 1`,
      [id]
    );

    // Verificar si hay detalles sin warehouse_id (pedidos del portal)
    const detailsWithoutWarehouse = detailsResult.rows.filter(d => !d.warehouse_id);

    if (detailsWithoutWarehouse.length > 0) {
      // Si se proporcionaron warehouse_assignments, usarlos
      if (warehouseAssignments && warehouseAssignments.length > 0) {
        for (const detail of detailsWithoutWarehouse) {
          const assignment = warehouseAssignments.find(a => a.detail_id === detail.id);
          if (!assignment || !assignment.warehouse_id) {
            throw new Error(`Falta asignar almacén para el producto "${detail.product_name}"`);
          }

          // Obtener nombre del almacén
          const warehouseInfo = await client.query(
            `SELECT name FROM warehouses WHERE id = $1 AND status = 'active'`,
            [assignment.warehouse_id]
          );

          if (warehouseInfo.rows.length === 0) {
            throw new Error(`Almacén no encontrado o inactivo para el producto "${detail.product_name}"`);
          }

          await client.query(
            `UPDATE order_details SET warehouse_id = $1, user_id_modification = $2, date_time_modification = NOW() WHERE id = $3`,
            [assignment.warehouse_id, userId, detail.id]
          );
          detail.warehouse_id = assignment.warehouse_id;
          detail.warehouse_name = warehouseInfo.rows[0].name;
        }
      } else {
        // Fallback: usar almacén principal
        const mainWarehouse = await client.query(
          `SELECT id, name FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1`
        );

        if (mainWarehouse.rows.length === 0) {
          throw new Error('El pedido tiene productos sin almacén asignado. Seleccione un almacén de salida para continuar.');
        }

        const mainWarehouseId = mainWarehouse.rows[0].id;

        for (const detail of detailsWithoutWarehouse) {
          await client.query(
            `UPDATE order_details SET warehouse_id = $1, user_id_modification = $2, date_time_modification = NOW() WHERE id = $3`,
            [mainWarehouseId, userId, detail.id]
          );
          detail.warehouse_id = mainWarehouseId;
          detail.warehouse_name = mainWarehouse.rows[0].name;
        }
      }

      // Re-obtener detalles con stock actualizado
      const updatedDetails = await client.query(
        `SELECT od.*, p.name AS product_name, p.product_type, w.name AS warehouse_name,
                pws.available_stock
         FROM order_details od
         JOIN products p ON od.product_id = p.id
         LEFT JOIN warehouses w ON od.warehouse_id = w.id
         LEFT JOIN product_warehouse_stock pws ON pws.product_id = od.product_id AND pws.warehouse_id = od.warehouse_id
         WHERE od.order_id = $1 AND od.status = 1`,
        [id]
      );
      detailsResult.rows = updatedDetails.rows;
    }

    // Verificar si el stock ya fue reservado (pedidos creados con create() ya tienen stock descontado)
    const existingMovements = await client.query(
      `SELECT COUNT(*) as count FROM inventory_movements
       WHERE order_id = $1 AND movement_type = 'SALIDA'`,
      [id]
    );
    const stockAlreadyReserved = parseInt(existingMovements.rows[0].count) > 0;

    // Solo validar y descontar stock si NO fue reservado previamente (pedidos del portal)
    if (!stockAlreadyReserved) {
      // Validar stock para cada detalle
      for (const detail of detailsResult.rows) {
        const availableStock = parseFloat(detail.available_stock) || 0;
        if (availableStock < parseFloat(detail.quantity)) {
          throw new Error(
            `Stock insuficiente para "${detail.product_name}" en almacén "${detail.warehouse_name || 'N/A'}". ` +
            `Disponible: ${availableStock}, Solicitado: ${detail.quantity}. ` +
            `Asigne un almacén diferente con stock disponible.`
          );
        }
      }

      // Descontar stock de cada detalle
      for (const detail of detailsResult.rows) {
        const isAccesorioDetail = isUnitProductType(detail.product_type);
        await inventoryService.updateStock({
          product_id: detail.product_id,
          warehouse_id: detail.warehouse_id,
          movement_type: 'SALIDA',
          quantity: parseFloat(detail.quantity),
          quantity_full: isAccesorioDetail ? 0 : parseInt(detail.quantity),
          quantity_empty: 0,
          order_id: order.id,
          reason: `Salida por pedido ${order.order_number} - En camino`
        }, userId, client);
      }
    }

    // Actualizar estado del pedido
    const updateResult = await client.query(
      `UPDATE orders
       SET order_status = 'EN_CAMINO',
           in_transit_datetime = NOW(),
           user_id_modification = $2,
           date_time_modification = NOW()
       WHERE id = $1
       RETURNING *`,
      [id, userId]
    );

    await client.query('COMMIT');

    const updatedOrder = updateResult.rows[0];

    // Notificar al cliente que el pedido está en camino
    notificationService.notifyOrderStatus(updatedOrder).catch(err => {
      console.error('Error enviando notificacion en camino:', err);
    });

    return updatedOrder;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Marcar llegada al destino y enviar notificacion al cliente
 * El repartidor marca que llego a la ubicacion del cliente
 */
const markArrived = async (id, userId) => {
  // Verificar que el pedido esta EN_CAMINO
  const checkQuery = `
    SELECT o.*, c.user_id AS customer_user_id, u.full_name AS customer_name
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE o.id = $1 AND o.order_status = 'EN_CAMINO'
  `;
  const checkResult = await pool.query(checkQuery, [id]);

  if (checkResult.rows.length === 0) {
    throw new Error('Pedido no encontrado o no esta EN_CAMINO');
  }

  const order = checkResult.rows[0];

  // Actualizar arrived_at y arrival_notified
  const query = `
    UPDATE orders
    SET arrived_at = NOW(),
        arrival_notified = TRUE,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING *
  `;
  const result = await pool.query(query, [id, userId]);
  const updatedOrder = result.rows[0];

  // Enviar notificacion sonora y visual al cliente
  try {
    await notificationService.create({
      user_id: order.customer_user_id,
      title: 'Tu pedido ha llegado',
      message: `El repartidor ha llegado a tu ubicacion con el pedido ${order.order_number}. Por favor, preparate para recibirlo.`,
      notification_type: 'PEDIDO',
      reference_id: id,
      reference_type: 'PEDIDO',
      is_urgent: true
    }, userId);

    // Notificar via WebSocket si esta disponible
    if (notificationService.notifyArrival) {
      await notificationService.notifyArrival(order);
    }
  } catch (err) {
    console.error('Error enviando notificacion de llegada:', err);
  }

  return {
    ...updatedOrder,
    notification_sent: true,
    message: 'Llegada registrada y cliente notificado'
  };
};

/**
 * Entregar pedido (logica completa)
 * Incluye registro detallado de intercambios de balones con trazabilidad
 * Soporta uso de puntos GANAGAS al momento de la entrega
 */
const deliver = async (id, deliveryData, userId) => {
  // `let`: si el cliente ya pagó desde la App (pago verificado por Gerencia),
  // los datos de cobro se reemplazan por los de ese pago.
  let {
    amount_paid,
    change_amount = 0,
    details_received,
    additional_returns,
    actual_payment_method,
    delivery_voucher_path,
    mixed_payment_details,
    use_ganagas_balance = false,
    ganagas_amount = 0,
    fise_dni = null,
    debt_payment = null
  } = deliveryData;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Get order with details
    const orderQuery = `
      SELECT o.*, c.id AS cust_id, c.ganagas_balance, c.pending_debt,
             c.first_purchase_date, c.maintenance_purchase_count,
             c.payment_behavior AS customer_payment_behavior,
             o.deliverer_id
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      WHERE o.id = $1 AND o.order_status = 'EN_CAMINO'
      FOR UPDATE OF o
    `;
    // FOR UPDATE: evita confirmar dos veces la misma entrega en paralelo y ordena
    // el bloqueo pedido → pago desde la App (igual que la verificación de Gerencia)
    const orderResult = await client.query(orderQuery, [id]);
    const order = orderResult.rows[0];

    if (!order) {
      throw new Error('Pedido no encontrado o no esta EN_CAMINO');
    }

    // Validar que el pedido tenga un repartidor asignado
    if (!order.deliverer_id) {
      throw new Error('El pedido debe tener un repartidor asignado antes de confirmar la entrega. Asigne un repartidor primero.');
    }

    // Pago desde la App del cliente:
    //  - EN_VERIFICACION: el cliente dice que ya pagó; no se entrega cobrando de nuevo
    //    hasta que Gerencia lo confirme u observe.
    //  - PAGADO (Gerencia verificó el ingreso): el repartidor no cobra; se registra
    //    como cobrado con el método y comprobante del pago de la App.
    //  - PENDIENTE (nunca enviado): se anula al final, porque se cobra en la entrega.
    const appPayment = await appPaymentModel.lockOpenForOrder(client, id);
    if (appPayment?.status === 'EN_VERIFICACION') {
      throw new Error(
        `El cliente envió un pago desde la App (${appPaymentModel.methodLabel(appPayment.payment_method)} ` +
        `${appPaymentModel.money(appPayment.amount)}) que Gerencia aún está verificando. ` +
        'No cobres de nuevo: pide a Gerencia que lo confirme u observe antes de confirmar la entrega.'
      );
    }
    const appPrepaid = appPayment?.status === 'PAGADO' ? appPayment : null;
    if (appPrepaid) {
      actual_payment_method = appPrepaid.payment_method;
      amount_paid = parseFloat(appPrepaid.amount);
      change_amount = 0;
      delivery_voucher_path = appPrepaid.voucher_path || null;
      mixed_payment_details = null;
      use_ganagas_balance = false;
      ganagas_amount = 0;
      fise_dni = null;
    }

    // El responsable de TODAS las operaciones derivadas de esta entrega es el repartidor asignado,
    // sin importar quién confirme la entrega (gerente, base o el mismo repartidor)
    const delivererId = order.deliverer_id;

    // Validar que el repartidor asignado tenga caja abierta
    // IMPORTANTE: La entrega SIEMPRE se registra en la caja del repartidor asignado,
    // sin importar quién confirme la entrega (gerente, base o el mismo repartidor)
    const activeCashRegister = await cashRegisterModel.getActiveByUserId(order.deliverer_id);
    if (!activeCashRegister) {
      // Obtener el nombre del repartidor para un mensaje más claro
      const delivererQuery = await client.query(
        'SELECT full_name FROM users WHERE id = $1',
        [order.deliverer_id]
      );
      const delivererName = delivererQuery.rows[0]?.full_name || 'El repartidor';
      throw new Error(`${delivererName} debe tener una caja abierta para poder confirmar la entrega de este pedido.`);
    }

    // Obtener almacén principal para las salidas de venta
    const mainWarehouseQuery = await client.query(
      "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
    );
    const mainWarehouseId = mainWarehouseQuery.rows[0]?.id;

    if (!mainWarehouseId) {
      throw new Error('No existe un almacén principal configurado. Configure un almacén como principal antes de procesar ventas.');
    }

    // Calcular puntos GANAGAS a usar (si se solicita en este momento)
    let ganagasToUse = parseFloat(order.ganagas_balance_used) || 0;
    if (use_ganagas_balance && ganagas_amount > 0) {
      // Validar que el cliente tiene suficiente saldo
      const customerBalance = parseFloat(order.ganagas_balance) || 0;
      const pendingDebt = parseFloat(order.pending_debt) || 0;

      // Obtener monto minimo de configuracion
      const minBalance = await getConfigValue(client, 'MINIMO_USO_SALDO');
      const minBalanceNum = parseFloat(minBalance) || 5;

      // Validar que el cliente tenga saldo suficiente
      if (customerBalance < minBalanceNum) {
        throw new Error(`Saldo minimo para usar: S/${minBalanceNum.toFixed(2)}`);
      }

      // Validar que el monto a usar sea >= al minimo
      if (parseFloat(ganagas_amount) < minBalanceNum) {
        throw new Error(`El monto minimo a utilizar es S/${minBalanceNum.toFixed(2)}`);
      }

      // No se puede usar saldo con deuda pendiente
      if (pendingDebt > 0) {
        throw new Error('No puede usar saldo GANAGAS con deuda pendiente');
      }

      // Calcular monto maximo a usar
      const maxToUse = Math.min(ganagas_amount, customerBalance, parseFloat(order.total));
      ganagasToUse = maxToUse;
    }

    // Update order status (incluyendo ganagas_balance_used si se usaron puntos)
    const updateOrderQuery = `
      UPDATE orders
      SET order_status = 'ENTREGADO',
          delivery_datetime = NOW(),
          amount_paid = $2,
          change_amount = $3,
          actual_payment_method = COALESCE($4, payment_method),
          delivery_voucher_path = $5,
          mixed_payment_details = $6,
          ganagas_balance_used = CASE WHEN $8::numeric > 0 THEN $8::numeric ELSE ganagas_balance_used END,
          user_id_modification = $7,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING *
    `;
    await client.query(updateOrderQuery, [
      id,
      amount_paid || order.total,
      change_amount,
      actual_payment_method,
      delivery_voucher_path,
      mixed_payment_details ? JSON.stringify(mixed_payment_details) : null,
      userId,
      ganagasToUse
    ]);

    // Guardar registros de pago en order_payments
    const paymentsCreated = [];
    if (mixed_payment_details && Array.isArray(mixed_payment_details)) {
      // Pago mixto: crear un registro por cada método
      for (const payment of mixed_payment_details) {
        const paymentRecord = {
          order_id: id,
          payment_method: payment.method,
          amount: parseFloat(payment.amount),
          voucher_path: payment.voucher_path || null,
          fise_voucher_number: payment.fise_voucher_number || null,
          fise_signature_path: payment.fise_signature_path || null,
          fise_dni: null
        };

        // Si el método es FISE o VALE_FISE, incluir fise_dni
        if (['FISE', 'VALE_FISE'].includes(payment.method)) {
          paymentRecord.fise_dni = payment.fise_dni || fise_dni || null;
        }

        const created = await orderPaymentModel.create(paymentRecord, delivererId, client);
        paymentsCreated.push(created);
      }
    } else if (actual_payment_method) {
      // Pago único
      const paymentRecord = {
        order_id: id,
        payment_method: actual_payment_method,
        amount: parseFloat(amount_paid || order.total),
        voucher_path: delivery_voucher_path || null,
        fise_voucher_number: null,
        fise_signature_path: null,
        fise_dni: null
      };

      // Si el método es FISE o VALE_FISE, incluir fise_dni
      if (['FISE', 'VALE_FISE'].includes(actual_payment_method)) {
        paymentRecord.fise_dni = fise_dni || null;
      }

      const created = await orderPaymentModel.create(paymentRecord, delivererId, client);
      paymentsCreated.push(created);
    }

    // Get order details (including container info and warehouse_id)
    const detailsQuery = `
      SELECT od.*, p.name AS product_name, p.is_exchangeable, p.product_type,
             od.includes_container, od.container_price, od.container_subtotal,
             od.warehouse_id, w.name AS warehouse_name
      FROM order_details od
      JOIN products p ON od.product_id = p.id
      LEFT JOIN warehouses w ON od.warehouse_id = w.id
      WHERE od.order_id = $1 AND od.status = 1
    `;
    const detailsResult = await client.query(detailsQuery, [id]);
    const orderDetails = detailsResult.rows;

    // Array para almacenar registros de intercambio
    const cylinderExchanges = [];

    // Process each detail
    for (const detail of orderDetails) {
      const isAccesorioDetail = isUnitProductType(detail.product_type);
      detail.quantity = isAccesorioDetail
        ? (parseFloat(detail.quantity) || 0)
        : (parseInt(detail.quantity) || 0);

      let emptyReceived = 0;
      let extraReturned = 0;
      let exchangeNotes = '';

      // Check if we have received info for this detail
      let warehouseDestinationId = null;
      if (details_received) {
        const received = details_received.find(d => d.id === detail.id || d.product_id === detail.product_id);
        if (received) {
          emptyReceived = parseInt(received.empty_received) || 0;
          extraReturned = parseInt(received.extra_returned) || 0;
          exchangeNotes = received.exchange_notes || '';
          warehouseDestinationId = received.warehouse_destination_id ? parseInt(received.warehouse_destination_id) : null;
        }
      }

      // Determinar el tipo de intercambio
      let exchangeType = 'SIN_INTERCAMBIO';
      let loanQuantity = 0;
      let loanId = null;

      // Solo procesar intercambios si el producto es de tipo BALON_GAS o BIDON_AGUA
      const isExchangeableProduct = ['BALON_GAS', 'BIDON_AGUA'].includes(detail.product_type);

      // VENTA CON ENVASE: Si includes_container=true, NO hay intercambio ni préstamo
      if (detail.includes_container) {
        exchangeType = 'VENTA_CON_ENVASE';
        // No se espera devolución, no se crea préstamo
        emptyReceived = 0;
        extraReturned = 0;
      } else if (isExchangeableProduct && detail.is_exchange) {
        if (emptyReceived === detail.quantity) {
          exchangeType = 'INTERCAMBIO_NORMAL';
        } else if (emptyReceived > detail.quantity) {
          // Cliente devolvio mas de lo esperado (posible devolucion de prestamo anterior)
          exchangeType = 'DEVOLUCION_EXTRA';
          extraReturned = emptyReceived - detail.quantity;
          emptyReceived = detail.quantity; // Ajustar para el calculo de stock
        } else if (emptyReceived < detail.quantity && emptyReceived > 0) {
          exchangeType = 'PRESTAMO_BALON';
          loanQuantity = detail.quantity - emptyReceived;
        } else if (emptyReceived === 0) {
          exchangeType = 'PRESTAMO_BALON';
          loanQuantity = detail.quantity;
        }
      } else if (isExchangeableProduct && extraReturned > 0) {
        // Devolucion de balones sin estar marcado como intercambio
        exchangeType = 'DEVOLUCION_EXTRA';
      }

      // Update order_details con la informacion de intercambio
      await client.query(`
        UPDATE order_details
        SET empty_received = $2,
            extra_returned = $3,
            exchange_notes = $4,
            warehouse_destination_id = $5,
            user_id_modification = $6,
            date_time_modification = NOW()
        WHERE id = $1
      `, [detail.id, emptyReceived, extraReturned, exchangeNotes, warehouseDestinationId, userId]);

      // NOTA: El stock ya fue descontado al crear el pedido (en función create)
      // Aquí SOLO registramos los vacíos recibidos como ENTRADA al almacén
      // Se usa el almacén del detalle, o el almacén destino si fue especificado, o el principal como fallback
      const totalEmptyReceived = emptyReceived + extraReturned;
      if (totalEmptyReceived > 0) {
        // Registrar entrada de vacíos al almacén (prioridad: warehouse_destination_id > detail.warehouse_id > mainWarehouseId)
        const targetWarehouseId = warehouseDestinationId || detail.warehouse_id || mainWarehouseId;
        await inventoryService.updateStock({
          product_id: detail.product_id,
          warehouse_id: targetWarehouseId,
          movement_type: 'ENTRADA',
          quantity: 0, // No movemos llenos, solo vacíos
          quantity_full: 0,
          quantity_empty: totalEmptyReceived,
          order_id: id,
          reason: `Recepción de vacíos - Pedido ${order.order_number}`
        }, delivererId, client);
      }

      // Create loan if exchange is incomplete
      if (loanQuantity > 0) {
        const loanResult = await client.query(`
          INSERT INTO customer_loans (
            product_id, customer_id, container_type, quantity, quantity_returned,
            debt_type, order_id, notes, status, user_id_register
          ) VALUES ($1, $2, $3, $4, 0, 'NOS_DEBEN', $5, $6, 1, $7)
          RETURNING id
        `, [
          detail.product_id,
          order.cust_id,
          detail.product_type,
          loanQuantity,
          id,
          `Prestamo por pedido ${order.order_number}`,
          delivererId
        ]);
        loanId = loanResult.rows[0]?.id;
      }

      // Procesar devoluciones extras (aplicar a prestamos anteriores)
      if (extraReturned > 0) {
        await processExtraReturns(client, order.cust_id, detail.product_id, extraReturned, delivererId, warehouseDestinationId);
      }

      // Registrar en cylinder_exchanges para trazabilidad completa
      // Incluye productos intercambiables Y ventas con envase
      if (isExchangeableProduct || detail.includes_container) {
        const exchangeResult = await client.query(`
          INSERT INTO cylinder_exchanges (
            order_id, order_detail_id, product_id, deliverer_id, customer_id,
            exchange_type, quantity_delivered, quantity_expected, quantity_received,
            quantity_extra_returned, customer_loan_id, loan_quantity, notes,
            warehouse_id, status, user_id_register
          ) VALUES ($1, $2, $3, $4, $5, $6::enum_exchange_type, $7, $8, $9, $10, $11, $12, $13, $14, 1, $15)
          RETURNING *
        `, [
          id,
          detail.id,
          detail.product_id,
          order.deliverer_id,
          order.cust_id,
          exchangeType,
          detail.quantity,
          // VENTA_CON_ENVASE: no se espera devolución
          detail.includes_container ? 0 : (detail.is_exchange ? detail.quantity : 0),
          emptyReceived,
          extraReturned,
          loanId,
          loanQuantity,
          detail.includes_container ? 'Venta con envase incluido - Sin devolución' : (exchangeNotes || null),
          warehouseDestinationId,
          delivererId
        ]);
        cylinderExchanges.push(exchangeResult.rows[0]);
      }
    }

    // Procesar devoluciones adicionales (envases con deuda que NO están en el pedido)
    // Frontend envía container_type (BALON_GAS, BIDON_AGUA, OTRO), se buscan préstamos por tipo
    const additionalReturnsProcessed = [];
    if (additional_returns && Array.isArray(additional_returns) && additional_returns.length > 0) {
      for (const addReturn of additional_returns) {
        const { container_type, product_id, quantity_returned, warehouse_destination_id, notes } = addReturn;

        if (quantity_returned > 0) {
          let processedLoans;
          let resolvedProductId = product_id || null;

          if (container_type && !product_id) {
            // Devolución viene por container_type (flujo normal del frontend)
            processedLoans = await processExtraReturnsByContainerType(
              client,
              order.cust_id,
              container_type,
              quantity_returned,
              delivererId,
              warehouse_destination_id
            );
            // Resolver product_id del primer préstamo procesado o buscar uno representativo
            if (processedLoans.length > 0) {
              resolvedProductId = processedLoans[0].product_id;
            } else {
              const productLookup = await client.query(
                `SELECT id FROM products WHERE product_type = $1 AND status = 'active' ORDER BY id ASC LIMIT 1`,
                [container_type]
              );
              resolvedProductId = productLookup.rows[0]?.id || null;
            }
          } else {
            // Devolución viene con product_id directo
            processedLoans = await processExtraReturns(
              client,
              order.cust_id,
              product_id,
              quantity_returned,
              delivererId,
              warehouse_destination_id
            );
            resolvedProductId = product_id;
          }

          // Crear un cylinder_exchange por cada préstamo afectado
          for (const processedLoan of processedLoans) {
            const loanProductId = processedLoan.product_id || resolvedProductId;
            if (!loanProductId) continue;

            let originalOrderDetailId = null;
            if (processedLoan.order_id) {
              const detailLookup = await client.query(`
                SELECT id FROM order_details
                WHERE order_id = $1 AND product_id = $2
                LIMIT 1
              `, [processedLoan.order_id, loanProductId]);
              originalOrderDetailId = detailLookup.rows[0]?.id || null;
            }

            const exchangeResult = await client.query(`
              INSERT INTO cylinder_exchanges (
                order_id, order_detail_id, product_id, deliverer_id, customer_id,
                exchange_type, quantity_delivered, quantity_expected, quantity_received,
                quantity_extra_returned, customer_loan_id, notes, warehouse_id, status, user_id_register
              ) VALUES ($1, $2, $3, $4, $5, 'DEVOLUCION_EXTRA'::enum_exchange_type, 0, 0, 0, $6, $7, $8, $9, 1, $10)
              RETURNING *
            `, [
              id,
              originalOrderDetailId,
              loanProductId,
              order.deliverer_id,
              order.cust_id,
              processedLoan.quantity_returned,
              processedLoan.loan_id,
              notes || `Devolución de deuda (préstamo #${processedLoan.loan_id}) durante pedido ${order.order_number}`,
              warehouse_destination_id,
              delivererId
            ]);

            additionalReturnsProcessed.push(exchangeResult.rows[0]);
            cylinderExchanges.push(exchangeResult.rows[0]);
          }

          // Si no se encontraron préstamos pero sí hubo devolución, registrar sin vínculo a préstamo
          if (processedLoans.length === 0 && resolvedProductId) {
            const exchangeResult = await client.query(`
              INSERT INTO cylinder_exchanges (
                order_id, order_detail_id, product_id, deliverer_id, customer_id,
                exchange_type, quantity_delivered, quantity_expected, quantity_received,
                quantity_extra_returned, notes, warehouse_id, status, user_id_register
              ) VALUES ($1, NULL, $2, $3, $4, 'DEVOLUCION_EXTRA'::enum_exchange_type, 0, 0, 0, $5, $6, $7, 1, $8)
              RETURNING *
            `, [
              id,
              resolvedProductId,
              order.deliverer_id,
              order.cust_id,
              quantity_returned,
              notes || `Devolución adicional durante pedido ${order.order_number}`,
              warehouse_destination_id,
              delivererId
            ]);

            additionalReturnsProcessed.push(exchangeResult.rows[0]);
            cylinderExchanges.push(exchangeResult.rows[0]);
          }
        }
      }
    }

    // IMPORTANTE: Procesar bonos GANAGAS ANTES de actualizar first_purchase_date
    // Esto permite que el bono de patrocinio se otorgue correctamente al detectar
    // que es la primera compra del referido (first_purchase_date = NULL)
    let bonusesGranted = [];
    try {
      bonusesGranted = await compensacionService.processOrderBonuses(id, delivererId, client);
    } catch (bonusError) {
      console.error('Error procesando bonos GANAGAS:', bonusError);
      // No fallamos la entrega si fallan los bonos, solo registramos el error
    }

    // Mark first purchase if needed (DESPUÉS de procesar bonos)
    if (!order.first_purchase_date) {
      await client.query(`
        UPDATE customers SET first_purchase_date = NOW() WHERE id = $1
      `, [order.cust_id]);
    }

    // Increment maintenance counter
    await client.query(`
      UPDATE customers
      SET maintenance_purchase_count = maintenance_purchase_count + 1
      WHERE id = $1
    `, [order.cust_id]);

    // Descontar saldo GANAGAS: solo la diferencia entre lo que se debe usar y lo ya descontado al crear el pedido
    const alreadyDeducted = parseFloat(order.ganagas_balance_used) || 0;
    const ganagasToDeduct = ganagasToUse - alreadyDeducted;

    if (ganagasToDeduct > 0) {
      await client.query(`
        UPDATE customers
        SET ganagas_balance = ganagas_balance - $2
        WHERE id = $1
      `, [order.cust_id, ganagasToDeduct]);

      // Record GANAGAS movement
      const previousBalance = parseFloat(order.ganagas_balance);
      const newBalance = previousBalance - ganagasToDeduct;

      await client.query(`
        INSERT INTO ganagas_movements (
          customer_id, bonus_type, amount, previous_balance, new_balance,
          order_id, description, status, user_id_register
        ) VALUES ($1, 'USO_SALDO', $2::numeric, $3::numeric, $4::numeric, $5, $6, 1, $7)
      `, [
        order.cust_id,
        -ganagasToDeduct,
        previousBalance,
        newBalance,
        id,
        `Uso de saldo en pedido ${order.order_number}`,
        delivererId
      ]);
    }

    // Pedido registrado a crédito, pero el cliente quedó en riesgo de cobranza
    // y el repartidor cobró con otro método: deja de ser crédito.
    // Igual si el pedido ya fue pagado desde la App (verificado por Gerencia).
    const riskPaidAtDelivery = order.is_credit && (
      Boolean(appPrepaid) || (
        order.customer_payment_behavior === 'RIESGO' &&
        (actual_payment_method || order.payment_method) !== 'CREDITO'
      )
    );
    if (riskPaidAtDelivery) {
      await client.query('UPDATE orders SET is_credit = false WHERE id = $1', [id]);
    }

    // Update debt if credit sale and register credit transaction
    if (order.is_credit && !riskPaidAtDelivery) {
      // Validar límite de crédito antes de incrementar deuda
      const creditValidation = await customerCreditModel.validateCreditLimit(order.cust_id, order.total);
      if (!creditValidation.allowed) {
        throw new Error(`No se puede entregar a crédito: ${creditValidation.reason}`);
      }

      const previousDebt = parseFloat(order.pending_debt) || 0;
      const creditAmount = parseFloat(order.total);
      const newDebt = previousDebt + creditAmount;

      await client.query(`
        UPDATE customers
        SET pending_debt = $2
        WHERE id = $1
      `, [order.cust_id, newDebt]);

      // Register credit transaction for audit trail
      await client.query(`
        INSERT INTO customer_credit_transactions (
          customer_id, transaction_type, origin, amount,
          previous_debt, new_debt, order_id, description,
          status, user_id_registration
        ) VALUES ($1, 'CARGO', 'VENTA_CREDITO', $2, $3, $4, $5, $6, 'active', $7)
      `, [
        order.cust_id,
        creditAmount,
        previousDebt,
        newDebt,
        id,
        `Venta a crédito - Pedido ${order.order_number}`,
        delivererId
      ]);
    }

    // Registrar venta en la caja del repartidor
    // Determinar método de pago efectivo para el registro
    const effectivePaymentMethod = actual_payment_method || order.payment_method;
    // Pagado desde la App: se registra exactamente lo que Gerencia verificó
    const saleAmount = appPrepaid
      ? parseFloat(appPrepaid.amount)
      : parseFloat(order.total) - ganagasToUse; // Total menos GANAGAS usado

    // Si es pago mixto, registrar cada método por separado
    if (mixed_payment_details && Array.isArray(mixed_payment_details)) {
      for (const payment of mixed_payment_details) {
        // Register in cash register (except for CREDITO which doesn't add cash)
        if (payment.method !== 'CREDITO') {
          await cashRegisterModel.registerSale(
            activeCashRegister.id,
            payment.method,
            parseFloat(payment.amount),
            id,
            client
          );
        }
      }

      // Check if mixed payment includes CREDITO and register credit transaction
      const creditPayment = mixed_payment_details.find(p => p.method === 'CREDITO');
      if (creditPayment && parseFloat(creditPayment.amount) > 0) {
        // Validar límite de crédito antes de incrementar deuda
        const creditValidation = await customerCreditModel.validateCreditLimit(order.cust_id, creditPayment.amount);
        if (!creditValidation.allowed) {
          throw new Error(`No se puede usar crédito en pago mixto: ${creditValidation.reason}`);
        }

        // Get current pending_debt (it may have been updated by is_credit block above)
        const currentDebtResult = await client.query(
          'SELECT pending_debt FROM customers WHERE id = $1',
          [order.cust_id]
        );
        const previousDebt = parseFloat(currentDebtResult.rows[0]?.pending_debt) || 0;
        const creditAmount = parseFloat(creditPayment.amount);
        const newDebt = previousDebt + creditAmount;

        // Update customer pending_debt
        await client.query(`
          UPDATE customers
          SET pending_debt = $2
          WHERE id = $1
        `, [order.cust_id, newDebt]);

        // Register credit transaction
        await client.query(`
          INSERT INTO customer_credit_transactions (
            customer_id, transaction_type, origin, amount,
            previous_debt, new_debt, order_id, description,
            status, user_id_registration
          ) VALUES ($1, 'CARGO', 'PAGO_MIXTO', $2, $3, $4, $5, $6, 'active', $7)
        `, [
          order.cust_id,
          creditAmount,
          previousDebt,
          newDebt,
          id,
          `Pago mixto con crédito - Pedido ${order.order_number}`,
          delivererId
        ]);
      }
    } else if (effectivePaymentMethod !== 'CREDITO' && saleAmount > 0) {
      // Pago único (no crédito)
      await cashRegisterModel.registerSale(
        activeCashRegister.id,
        effectivePaymentMethod,
        saleAmount,
        id,
        client
      );
    } else if (effectivePaymentMethod === 'CREDITO') {
      // Para crédito, vincular el pedido a la caja sin agregar monto
      await client.query(`
        UPDATE orders SET cash_register_id = $1 WHERE id = $2
      `, [activeCashRegister.id, id]);

      // Incrementar contador de pedidos
      await client.query(`
        UPDATE cash_registers SET orders_count = orders_count + 1 WHERE id = $1
      `, [activeCashRegister.id]);

      // Registrar transacción de crédito si el pedido NO fue marcado como is_credit
      // (es decir, el cliente decidió pagar a crédito al momento de la entrega)
      if (!order.is_credit) {
        const creditAmount = parseFloat(order.total) - ganagasToUse;

        // Validar límite de crédito antes de incrementar deuda
        const creditValidation = await customerCreditModel.validateCreditLimit(order.cust_id, creditAmount);
        if (!creditValidation.allowed) {
          throw new Error(`No se puede pagar a crédito: ${creditValidation.reason}`);
        }

        const currentDebtResult = await client.query(
          'SELECT pending_debt FROM customers WHERE id = $1',
          [order.cust_id]
        );
        const previousDebt = parseFloat(currentDebtResult.rows[0]?.pending_debt) || 0;
        const newDebt = previousDebt + creditAmount;

        // Actualizar deuda del cliente
        await client.query(`
          UPDATE customers SET pending_debt = $2 WHERE id = $1
        `, [order.cust_id, newDebt]);

        // Marcar el pedido como venta a crédito
        await client.query(`
          UPDATE orders SET is_credit = true WHERE id = $1
        `, [id]);

        // Registrar transacción de crédito
        await client.query(`
          INSERT INTO customer_credit_transactions (
            customer_id, transaction_type, origin, amount,
            previous_debt, new_debt, order_id, description,
            status, user_id_registration
          ) VALUES ($1, 'CARGO', 'VENTA_CREDITO', $2, $3, $4, $5, $6, 'active', $7)
        `, [
          order.cust_id,
          creditAmount,
          previousDebt,
          newDebt,
          id,
          `Pago a crédito en entrega - Pedido ${order.order_number}`,
          delivererId
        ]);
      }
    }

    // Procesar cobro de deuda de crédito si se incluye
    if (debt_payment && parseFloat(debt_payment.amount) > 0) {
      const debtPaymentAmount = parseFloat(debt_payment.amount);
      const debtPaymentMethod = debt_payment.payment_method || 'EFECTIVO';
      const debtVoucherPath = debt_payment.voucher_path || null;
      const debtFiseDni = debt_payment.fise_dni || null;
      const debtMixedDetails = debt_payment.mixed_payment_details || null;

      // Obtener deuda actual del cliente
      const currentDebtResult = await client.query(
        'SELECT pending_debt FROM customers WHERE id = $1',
        [order.cust_id]
      );
      const currentDebt = parseFloat(currentDebtResult.rows[0]?.pending_debt) || 0;

      // Calcular monto real a cobrar (no puede ser más que la deuda actual)
      const actualPaymentAmount = Math.min(debtPaymentAmount, currentDebt);

      if (actualPaymentAmount > 0) {
        const previousDebt = currentDebt;
        const newDebt = currentDebt - actualPaymentAmount;

        // Actualizar pending_debt del cliente
        await client.query(`
          UPDATE customers
          SET pending_debt = $2
          WHERE id = $1
        `, [order.cust_id, newDebt]);

        // Determinar origen según si es pago total o parcial
        const origin = newDebt === 0 ? 'PAGO_TOTAL' : 'PAGO_PARCIAL';

        // Construir descripción con información adicional
        let description = `Cobro de deuda durante entrega - Pedido ${order.order_number}`;
        if (debtFiseDni) {
          description += ` - FISE DNI: ${debtFiseDni}`;
        }
        if (debtMixedDetails && Array.isArray(debtMixedDetails)) {
          const mixedSummary = debtMixedDetails.map(p => `${p.label || p.method}: S/${parseFloat(p.amount).toFixed(2)}`).join(', ');
          description += ` - Pago Mixto: ${mixedSummary}`;
        }

        // Registrar transacción de crédito (ABONO) con voucher y método de pago
        await client.query(`
          INSERT INTO customer_credit_transactions (
            customer_id, transaction_type, origin, amount,
            previous_debt, new_debt, order_id, description,
            voucher_path, payment_method,
            collected_by, collection_date, status, user_id_registration
          ) VALUES ($1, 'ABONO', $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), 'active', $10)
        `, [
          order.cust_id,
          origin,
          actualPaymentAmount,
          previousDebt,
          newDebt,
          id,
          description,
          debtVoucherPath,
          debtPaymentMethod,
          delivererId
        ]);

        // Registrar ingreso en caja según el método de pago
        if (debtPaymentMethod === 'MIXTO' && debtMixedDetails) {
          // Registrar cada componente del pago mixto
          for (const payment of debtMixedDetails) {
            if (payment.method !== 'CREDITO' && parseFloat(payment.amount) > 0) {
              await cashRegisterModel.registerSale(
                activeCashRegister.id,
                payment.method,
                parseFloat(payment.amount),
                id,
                client
              );
            }
          }
        } else if (debtPaymentMethod !== 'CREDITO') {
          await cashRegisterModel.registerSale(
            activeCashRegister.id,
            debtPaymentMethod,
            actualPaymentAmount,
            id,
            client
          );
        }
      }
    }

    // Pago desde la App: marcar como aplicado a esta entrega, o anular el que
    // nunca se envió (se cobró en la puerta). Uno OBSERVADO queda para Gerencia.
    if (appPrepaid) {
      await appPaymentModel.markAppliedOnDelivery(client, appPrepaid, userId);
    } else if (appPayment?.status === 'PENDIENTE') {
      await appPaymentModel.voidOnDelivery(client, appPayment, userId);
    }

    await client.query('COMMIT');

    // Riesgo de cobranza: un pedido pagado en la entrega o un nuevo crédito
    // puede cambiar la calificación (no bloquea la respuesta)
    creditRiskService.reevaluateCustomer(order.cust_id);

    // Notificar al cliente sobre la entrega
    const deliveredOrder = { ...order, order_status: 'ENTREGADO' };
    notificationService.notifyOrderStatus(deliveredOrder).catch(err => {
      console.error('Error enviando notificacion de entrega:', err);
    });

    // Notificar bonos GANAGAS ganados
    if (bonusesGranted.length > 0) {
      const customerUserQuery = `SELECT user_id FROM customers WHERE id = $1`;
      const customerUserResult = await pool.query(customerUserQuery, [order.cust_id]);
      const custUserId = customerUserResult.rows[0]?.user_id;

      if (custUserId) {
        for (const bonus of bonusesGranted) {
          if (bonus.beneficiary === 'Cliente' && bonus.amount > 0) {
            notificationService.notifyGanagasMovement({
              id: order.id,
              amount: bonus.amount,
              description: `${bonus.type} por pedido ${order.order_number}`
            }, custUserId).catch(err => {
              console.error('Error enviando notificacion GANAGAS:', err);
            });
          }
        }
      }
    }

    return {
      success: true,
      message: 'Pedido entregado exitosamente',
      bonuses: bonusesGranted,
      cylinderExchanges: cylinderExchanges,
      additionalReturns: additionalReturnsProcessed,
      payments: paymentsCreated,
      app_payment_applied: Boolean(appPrepaid)
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Cancelar pedido
 * Al cancelar, se reintegra el stock que fue reservado al crear el pedido
 * El stock se reintegra al almacén específico de cada detalle
 */
const cancel = async (id, reason, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el pedido existe y puede ser cancelado
    const orderQuery = `
      SELECT o.*, od.product_id, od.quantity
      FROM orders o
      JOIN order_details od ON od.order_id = o.id AND od.status = 1
      WHERE o.id = $1 AND o.order_status NOT IN ('ENTREGADO', 'CANCELADO')
    `;
    const orderResult = await client.query(orderQuery, [id]);

    if (orderResult.rows.length === 0) {
      throw new Error('Pedido no encontrado o no puede ser cancelado');
    }

    const order = orderResult.rows[0];

    // Obtener almacén principal como fallback
    const mainWarehouseQuery = await client.query(
      "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
    );
    const mainWarehouseId = mainWarehouseQuery.rows[0]?.id;

    if (!mainWarehouseId) {
      throw new Error('No existe un almacén principal configurado');
    }

    // Verificar si el stock fue descontado previamente (pedidos del portal NO descuentan stock al crear,
    // solo al marcar en camino. Si se cancela antes de eso, no hay stock que reintegrar)
    const existingSalidas = await client.query(
      `SELECT COUNT(*) as count FROM inventory_movements
       WHERE order_id = $1 AND movement_type = 'SALIDA'`,
      [id]
    );
    const hasStockDeducted = parseInt(existingSalidas.rows[0].count) > 0;

    if (hasStockDeducted) {
      // Obtener todos los detalles del pedido para reintegrar stock (incluyendo warehouse_id y product_type)
      const detailsQuery = `
        SELECT od.product_id, od.quantity, od.warehouse_id, p.product_type
        FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = $1 AND od.status = 1
      `;
      const detailsResult = await client.query(detailsQuery, [id]);

      // Reintegrar stock de cada producto al almacén correspondiente
      for (const detail of detailsResult.rows) {
        // Usar el warehouse_id del detalle, o el principal como fallback
        const targetWarehouseId = detail.warehouse_id || mainWarehouseId;
        const isAccesorioDetail = isUnitProductType(detail.product_type);
        await inventoryService.updateStock({
          product_id: detail.product_id,
          warehouse_id: targetWarehouseId,
          movement_type: 'ENTRADA',
          quantity: parseFloat(detail.quantity),
          quantity_full: isAccesorioDetail ? 0 : parseInt(detail.quantity),
          quantity_empty: 0,
          order_id: id,
          reason: `Reintegro por cancelación de pedido ${order.order_number}`
        }, userId, client);
      }
    }

    // Reintegrar saldo GANAGAS si se usó en este pedido
    const ganagasUsedInOrder = parseFloat(order.ganagas_balance_used) || 0;
    if (ganagasUsedInOrder > 0) {
      // Obtener saldo actual del cliente
      const customerResult = await client.query(
        'SELECT ganagas_balance FROM customers WHERE id = $1',
        [order.customer_id]
      );
      const previousBalance = parseFloat(customerResult.rows[0]?.ganagas_balance) || 0;
      const newBalance = previousBalance + ganagasUsedInOrder;

      await client.query(
        'UPDATE customers SET ganagas_balance = ganagas_balance + $1 WHERE id = $2',
        [ganagasUsedInOrder, order.customer_id]
      );

      await client.query(`
        INSERT INTO ganagas_movements (
          customer_id, bonus_type, amount, previous_balance, new_balance,
          order_id, description, status, user_id_register
        ) VALUES ($1, 'AJUSTE_MANUAL', $2::numeric, $3::numeric, $4::numeric, $5, $6, 1, $7)
      `, [
        order.customer_id,
        ganagasUsedInOrder,
        previousBalance,
        newBalance,
        id,
        `Reintegro por cancelación de pedido ${order.order_number}`,
        userId
      ]);
    }

    // Actualizar estado del pedido
    const updateQuery = `
      UPDATE orders
      SET order_status = 'CANCELADO',
          notes = COALESCE(notes, '') || ' | Cancelado: ' || $3,
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING *
    `;
    const result = await client.query(updateQuery, [id, userId, reason || 'Sin motivo']);
    const cancelledOrder = result.rows[0];

    await client.query('COMMIT');

    // Notificar al cliente sobre la cancelacion
    notificationService.notifyOrderStatus(cancelledOrder).catch(err => {
      console.error('Error enviando notificacion de cancelacion:', err);
    });

    return cancelledOrder;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener pedidos por repartidor
 */
const getByDeliverer = async (delivererId, status = null) => {
  let whereClause = `WHERE o.deliverer_id = $1 AND o.status = 1`;
  const params = [delivererId];

  if (status) {
    whereClause += ` AND o.order_status = $2`;
    params.push(status);
  } else {
    whereClause += ` AND o.order_status IN ('ASIGNADO', 'EN_CAMINO')`;
  }

  const query = `
    SELECT
      o.id, o.order_number, o.order_status,
      o.delivery_address, o.delivery_reference,
      o.latitude, o.longitude, o.total, o.payment_method,
      o.order_datetime, o.scheduled_at, o.assignment_datetime,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.ganagas_balance,
      c.pending_debt,
      c.credit_limit,
      c.payment_behavior AS customer_payment_behavior,
      c.risk_reason AS customer_risk_reason,
      COALESCE(
        (SELECT json_agg(json_build_object(
          'product_id', od.product_id,
          'product_name', p.name,
          'quantity', od.quantity,
          'unit_price', od.unit_price,
          'subtotal', od.subtotal,
          'is_exchange', od.is_exchange,
          'includes_container', od.includes_container,
          'container_price', od.container_price,
          'container_subtotal', od.container_subtotal,
          'warehouse_id', od.warehouse_id
        ))
        FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1),
        '[]'::json
      ) AS details
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    ${whereClause}
    ORDER BY o.order_datetime ASC
  `;
  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener conteo de pedidos por estado
 * Usado para los cards de resumen en la página de pedidos
 */
const getCountByStatus = async () => {
  const query = `
    SELECT
      order_status,
      COUNT(*) as count
    FROM orders
    WHERE status = 1 AND order_status != 'DELETED'
    GROUP BY order_status
  `;
  const result = await pool.query(query);

  // Convertir array a objeto con formato { ESTADO: { count: X } }
  const counts = {};
  result.rows.forEach(row => {
    counts[row.order_status] = { count: parseInt(row.count) };
  });

  return counts;
};

/**
 * Obtener pedidos pendientes (sin asignar o confirmados)
 */
const getPending = async () => {
  const query = `
    SELECT
      o.id, o.order_number, o.order_status,
      o.delivery_address, o.delivery_reference,
      o.total, o.payment_method, o.order_datetime, o.scheduled_at,
      u.full_name AS customer_name,
      u.phone AS customer_phone
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE o.order_status IN ('PENDIENTE', 'CONFIRMADO')
    AND o.status = 1
    ORDER BY o.order_datetime ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener historial de pedidos de cliente
 */
const getByCustomer = async (customerId, limit = 10) => {
  const query = `
    SELECT
      o.id, o.order_number, o.order_status,
      o.total, o.payment_method, o.is_credit,
      o.order_datetime, o.delivery_datetime
    FROM orders o
    WHERE o.customer_id = $1 AND o.status = 1 AND o.order_status != 'DELETED'
    ORDER BY o.order_datetime DESC
    LIMIT $2
  `;
  const result = await pool.query(query, [customerId, limit]);
  return result.rows;
};

/**
 * Obtener resumen de pedidos
 */
const getSummary = async (dateFrom = null, dateTo = null) => {
  let whereClause = `WHERE o.status = 1 AND o.order_status != 'DELETED'`;
  const params = [];
  let paramIndex = 1;

  if (dateFrom) {
    whereClause += ` AND o.order_datetime >= $${paramIndex++}`;
    params.push(dateFrom);
  }
  if (dateTo) {
    whereClause += ` AND o.order_datetime <= $${paramIndex++}`;
    params.push(dateTo);
  }

  const query = `
    SELECT
      order_status,
      COUNT(*) AS count,
      SUM(total) AS total_amount
    FROM orders o
    ${whereClause}
    GROUP BY order_status
  `;
  const result = await pool.query(query, params);

  const summary = {
    PENDIENTE: { count: 0, total_amount: 0 },
    CONFIRMADO: { count: 0, total_amount: 0 },
    ASIGNADO: { count: 0, total_amount: 0 },
    EN_CAMINO: { count: 0, total_amount: 0 },
    ENTREGADO: { count: 0, total_amount: 0 },
    CANCELADO: { count: 0, total_amount: 0 }
  };

  result.rows.forEach(r => {
    summary[r.order_status] = {
      count: parseInt(r.count),
      total_amount: parseFloat(r.total_amount) || 0
    };
  });

  return summary;
};

/**
 * Helper para obtener configuracion
 */
const getConfigValue = async (client, key) => {
  const result = await client.query(
    'SELECT value FROM configurations WHERE key = $1 AND status = \'active\'',
    [key]
  );
  return result.rows[0]?.value || '0';
};

/**
 * Procesar devoluciones extras de balones
 * Aplica los balones devueltos a prestamos anteriores del cliente (FIFO)
 * @param {object} client - Cliente de base de datos
 * @param {number} customerId - ID del cliente
 * @param {number} productId - ID del producto
 * @param {number} extraQuantity - Cantidad extra devuelta
 * @param {number} userId - ID del usuario que registra
 * @param {number|null} warehouseId - ID del almacén destino (opcional)
 */
const processExtraReturns = async (client, customerId, productId, extraQuantity, userId, warehouseId = null) => {
  if (extraQuantity <= 0) return [];

  const processedReturns = [];
  let remainingToReturn = extraQuantity;

  // Buscar prestamos pendientes del cliente para este producto (FIFO - mas antiguos primero)
  const loansQuery = `
    SELECT cl.*, (cl.quantity - cl.quantity_returned) AS pending_quantity
    FROM customer_loans cl
    WHERE cl.customer_id = $1
      AND cl.product_id = $2
      AND cl.debt_type = 'NOS_DEBEN'
      AND cl.status != 3
      AND (cl.quantity - cl.quantity_returned) > 0
    ORDER BY cl.loan_date ASC
  `;
  const loansResult = await client.query(loansQuery, [customerId, productId]);

  for (const loan of loansResult.rows) {
    if (remainingToReturn <= 0) break;

    const pendingQuantity = parseInt(loan.pending_quantity);
    const toReturn = Math.min(pendingQuantity, remainingToReturn);

    // Actualizar el prestamo
    const newQuantityReturned = parseInt(loan.quantity_returned) + toReturn;
    const isComplete = newQuantityReturned >= parseInt(loan.quantity);

    await client.query(`
      UPDATE customer_loans
      SET quantity_returned = $2,
          status = $3,
          return_date = CASE WHEN $3 = 3 THEN NOW() ELSE return_date END,
          user_id_modification = $4,
          date_time_modification = NOW()
      WHERE id = $1
    `, [loan.id, newQuantityReturned, isComplete ? 3 : 2, userId]);

    // Registrar la devolucion en customer_loan_returns (con almacén destino)
    await client.query(`
      INSERT INTO customer_loan_returns (
        customer_loan_id, customer_id, quantity_returned, returned_by,
        warehouse_id, notes, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $4)
    `, [
      loan.id,
      customerId,
      toReturn,
      userId,
      warehouseId,
      'Devolucion automatica durante entrega'
    ]);

    processedReturns.push({
      loan_id: loan.id,
      order_id: loan.order_id,
      product_id: loan.product_id,
      quantity_returned: toReturn,
      loan_complete: isComplete
    });

    remainingToReturn -= toReturn;
  }

  // Si hay almacén destino, registrar ingreso al stock del almacén
  if (warehouseId && extraQuantity > 0) {
    // Registrar movimiento de inventario de ENTRADA al almacén
    await client.query(`
      INSERT INTO inventory_movements (
        product_id, warehouse_id, movement_type, quantity, quantity_full, quantity_empty,
        reason, status, user_id_register, date_time_register
      ) VALUES ($1, $2, 'ENTRADA', 0, 0, $3, $4, 1, $5, NOW())
    `, [productId, warehouseId, extraQuantity, 'Devolucion extra de envase durante entrega', userId]);

    // Obtener el tipo de producto para determinar el container_type
    const productResult = await client.query(
      'SELECT product_type FROM products WHERE id = $1',
      [productId]
    );
    const containerType = productResult.rows[0]?.product_type;

    // Actualizar stock de envases vacíos en la tabla separada empty_container_stock
    if (containerType && ['BALON_GAS', 'BIDON_AGUA'].includes(containerType)) {
      await emptyContainerStockModel.increment(containerType, warehouseId, extraQuantity, client);
    }
  }

  return processedReturns;
};

/**
 * Procesar devoluciones extras por container_type
 * Similar a processExtraReturns pero busca prestamos por container_type en vez de product_id
 * Se usa cuando las devoluciones adicionales vienen agrupadas por tipo de envase
 */
const processExtraReturnsByContainerType = async (client, customerId, containerType, extraQuantity, userId, warehouseId = null) => {
  if (extraQuantity <= 0) return [];

  const processedReturns = [];
  let remainingToReturn = extraQuantity;

  // Buscar prestamos pendientes del cliente por container_type (FIFO - mas antiguos primero)
  const loansQuery = `
    SELECT cl.*, (cl.quantity - cl.quantity_returned) AS pending_quantity
    FROM customer_loans cl
    WHERE cl.customer_id = $1
      AND cl.container_type = $2
      AND cl.debt_type = 'NOS_DEBEN'
      AND cl.status != 3
      AND (cl.quantity - cl.quantity_returned) > 0
    ORDER BY cl.loan_date ASC
  `;
  const loansResult = await client.query(loansQuery, [customerId, containerType]);

  for (const loan of loansResult.rows) {
    if (remainingToReturn <= 0) break;

    const pendingQuantity = parseInt(loan.pending_quantity);
    const toReturn = Math.min(pendingQuantity, remainingToReturn);

    const newQuantityReturned = parseInt(loan.quantity_returned) + toReturn;
    const isComplete = newQuantityReturned >= parseInt(loan.quantity);

    await client.query(`
      UPDATE customer_loans
      SET quantity_returned = $2,
          status = $3,
          return_date = CASE WHEN $3 = 3 THEN NOW() ELSE return_date END,
          user_id_modification = $4,
          date_time_modification = NOW()
      WHERE id = $1
    `, [loan.id, newQuantityReturned, isComplete ? 3 : 2, userId]);

    await client.query(`
      INSERT INTO customer_loan_returns (
        customer_loan_id, customer_id, quantity_returned, returned_by,
        warehouse_id, notes, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $4)
    `, [
      loan.id,
      customerId,
      toReturn,
      userId,
      warehouseId,
      'Devolucion automatica durante entrega'
    ]);

    processedReturns.push({
      loan_id: loan.id,
      order_id: loan.order_id,
      product_id: loan.product_id,
      quantity_returned: toReturn,
      loan_complete: isComplete
    });

    remainingToReturn -= toReturn;
  }

  // Si hay almacén destino, registrar ingreso al stock del almacén
  if (warehouseId && extraQuantity > 0) {
    // Buscar un product_id representativo para el inventory_movement
    // Usar el product_id del primer préstamo procesado, o buscar un producto activo del tipo
    let representativeProductId = processedReturns.length > 0 ? processedReturns[0].product_id : null;

    if (!representativeProductId) {
      const productLookup = await client.query(
        `SELECT id FROM products WHERE product_type = $1 AND status = 'active' ORDER BY id ASC LIMIT 1`,
        [containerType]
      );
      representativeProductId = productLookup.rows[0]?.id || null;
    }

    if (representativeProductId) {
      await client.query(`
        INSERT INTO inventory_movements (
          product_id, warehouse_id, movement_type, quantity, quantity_full, quantity_empty,
          reason, status, user_id_register, date_time_register
        ) VALUES ($1, $2, 'ENTRADA', 0, 0, $3, $4, 1, $5, NOW())
      `, [representativeProductId, warehouseId, extraQuantity, 'Devolucion extra de envase durante entrega', userId]);
    }

    // Actualizar stock de envases vacíos
    if (['BALON_GAS', 'BIDON_AGUA'].includes(containerType)) {
      await emptyContainerStockModel.increment(containerType, warehouseId, extraQuantity, client);
    }
  }

  return processedReturns;
};

/**
 * Obtener historial de intercambios por repartidor
 */
const getCylinderExchangesByDeliverer = async (delivererId, dateFrom = null, dateTo = null) => {
  let whereClause = `WHERE ce.deliverer_id = $1 AND ce.status = 1`;
  const params = [delivererId];
  let paramIndex = 2;

  if (dateFrom) {
    whereClause += ` AND ce.date_time_register >= $${paramIndex++}`;
    params.push(dateFrom);
  }
  if (dateTo) {
    whereClause += ` AND ce.date_time_register <= $${paramIndex++}`;
    params.push(dateTo);
  }

  const query = `
    SELECT
      ce.*,
      o.order_number,
      p.name AS product_name,
      p.code AS product_code,
      cu.full_name AS customer_name
    FROM cylinder_exchanges ce
    JOIN orders o ON ce.order_id = o.id
    JOIN products p ON ce.product_id = p.id
    JOIN customers c ON ce.customer_id = c.id
    JOIN users cu ON c.user_id = cu.id
    ${whereClause}
    ORDER BY ce.date_time_register DESC
  `;
  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener resumen de intercambios por repartidor
 */
const getCylinderExchangeSummary = async (delivererId, date = null) => {
  const targetDate = date || new Date().toISOString().split('T')[0];

  const query = `
    SELECT
      exchange_type,
      COUNT(*) AS count,
      SUM(quantity_delivered) AS total_delivered,
      SUM(quantity_received) AS total_received,
      SUM(quantity_extra_returned) AS total_extra,
      SUM(loan_quantity) AS total_loans
    FROM cylinder_exchanges
    WHERE deliverer_id = $1
      AND DATE(date_time_register) = $2
      AND status = 1
    GROUP BY exchange_type
  `;
  const result = await pool.query(query, [delivererId, targetDate]);

  const summary = {
    INTERCAMBIO_NORMAL: { count: 0, delivered: 0, received: 0 },
    PRESTAMO_BALON: { count: 0, delivered: 0, loans: 0 },
    DEVOLUCION_EXTRA: { count: 0, extra_received: 0 },
    SIN_INTERCAMBIO: { count: 0, delivered: 0 }
  };

  result.rows.forEach(r => {
    summary[r.exchange_type] = {
      count: parseInt(r.count),
      delivered: parseInt(r.total_delivered) || 0,
      received: parseInt(r.total_received) || 0,
      extra_received: parseInt(r.total_extra) || 0,
      loans: parseInt(r.total_loans) || 0
    };
  });

  return summary;
};

/**
 * Obtener repartidores disponibles
 */
const getDeliverers = async () => {
  const query = `
    SELECT u.id, u.full_name, u.phone
    FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE r.code = 'REPARTIDOR' AND u.status = 'active'
    ORDER BY u.full_name
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener conteo de pedidos pendientes
 */
const getPendingCount = async () => {
  const query = `
    SELECT COUNT(*) as count
    FROM orders
    WHERE order_status IN ('PENDIENTE', 'CONFIRMADO')
    AND status = 1
  `;
  const result = await pool.query(query);
  return parseInt(result.rows[0].count, 10);
};

/**
 * Pre-registrar pago e intercambios por gerente/base
 * Permite que un usuario (gerente/base) registre el pago e intercambios
 * de un pedido asignado a un repartidor ANTES de la entrega física
 */
const preregisterPaymentAndExchange = async (orderId, preregisterData, userId) => {
  const {
    payment_details,
    exchange_details,
    notes
  } = preregisterData;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el pedido existe y está en estado válido para pre-registro
    const orderQuery = `
      SELECT o.*, c.id AS cust_id, u.full_name AS customer_name,
             du.full_name AS deliverer_name, du.id AS deliverer_user_id
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      JOIN users u ON c.user_id = u.id
      LEFT JOIN users du ON o.deliverer_id = du.id
      WHERE o.id = $1 AND o.status = 1
    `;
    const orderResult = await client.query(orderQuery, [orderId]);
    const order = orderResult.rows[0];

    if (!order) {
      throw new Error('Pedido no encontrado');
    }

    // Solo se puede pre-registrar pedidos ASIGNADOS o EN_CAMINO
    if (!['ASIGNADO', 'EN_CAMINO'].includes(order.order_status)) {
      throw new Error(`El pedido debe estar ASIGNADO o EN_CAMINO para pre-registrar. Estado actual: ${order.order_status}`);
    }

    // Verificar que no esté ya entregado o cancelado
    if (['ENTREGADO', 'CANCELADO'].includes(order.order_status)) {
      throw new Error('No se puede pre-registrar un pedido entregado o cancelado');
    }

    // Obtener nombre del usuario que pre-registra
    const userQuery = `SELECT full_name FROM users WHERE id = $1`;
    const userResult = await client.query(userQuery, [userId]);
    const userName = userResult.rows[0]?.full_name || 'Usuario desconocido';

    // Preparar detalles del pago pre-registrado
    const paymentPreregisteredDetails = payment_details ? {
      ...payment_details,
      preregistered_by_name: userName,
      preregistered_at: new Date().toISOString()
    } : null;

    // Preparar detalles de intercambios pre-registrados
    const exchangePreregisteredDetails = exchange_details ? {
      items: exchange_details,
      preregistered_by_name: userName,
      preregistered_at: new Date().toISOString()
    } : null;

    // Actualizar el pedido con los datos de pre-registro
    const updateQuery = `
      UPDATE orders
      SET payment_preregistered_by = CASE WHEN $2::jsonb IS NOT NULL THEN $5 ELSE payment_preregistered_by END,
          payment_preregistered_at = CASE WHEN $2::jsonb IS NOT NULL THEN NOW() ELSE payment_preregistered_at END,
          payment_preregistered_details = COALESCE($2::jsonb, payment_preregistered_details),
          exchange_preregistered_by = CASE WHEN $3::jsonb IS NOT NULL THEN $5 ELSE exchange_preregistered_by END,
          exchange_preregistered_at = CASE WHEN $3::jsonb IS NOT NULL THEN NOW() ELSE exchange_preregistered_at END,
          exchange_preregistered_details = COALESCE($3::jsonb, exchange_preregistered_details),
          preregistration_notes = COALESCE($4, preregistration_notes),
          user_id_modification = $5,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING *
    `;
    const updateResult = await client.query(updateQuery, [
      orderId,
      paymentPreregisteredDetails ? JSON.stringify(paymentPreregisteredDetails) : null,
      exchangePreregisteredDetails ? JSON.stringify(exchangePreregisteredDetails) : null,
      notes || null,
      userId
    ]);

    const updatedOrder = updateResult.rows[0];

    await client.query('COMMIT');

    // Notificar al repartidor que hay un pre-registro
    if (order.deliverer_user_id) {
      try {
        await notificationService.create({
          user_id: order.deliverer_user_id,
          title: 'Pago/Intercambio Pre-registrado',
          message: `El pedido ${order.order_number} ha sido pre-registrado por ${userName}. Solo necesitas entregar el producto.`,
          notification_type: 'PEDIDO',
          reference_id: orderId,
          reference_type: 'PEDIDO_PREREGISTRADO'
        }, userId);
      } catch (notifError) {
        console.error('Error enviando notificación de pre-registro:', notifError);
      }
    }

    return {
      success: true,
      message: 'Pre-registro realizado exitosamente',
      data: {
        order_id: orderId,
        order_number: order.order_number,
        customer_name: order.customer_name,
        deliverer_name: order.deliverer_name,
        payment_preregistered: !!paymentPreregisteredDetails,
        exchange_preregistered: !!exchangePreregisteredDetails,
        preregistered_by: userName,
        preregistered_at: new Date().toISOString()
      }
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener pedidos asignados a un repartidor incluyendo información de pre-registro
 * Usado para que el repartidor vea qué pedidos ya tienen pago/intercambio pre-registrado
 */
const getByDelivererWithPreregistration = async (delivererId, status = null) => {
  let whereClause = `WHERE o.deliverer_id = $1 AND o.status = 1`;
  const params = [delivererId];

  if (status) {
    whereClause += ` AND o.order_status = $2`;
    params.push(status);
  } else {
    // Incluir activos y entregados del día actual para el historial
    whereClause += ` AND (
      o.order_status IN ('ASIGNADO', 'EN_CAMINO')
      OR (o.order_status = 'ENTREGADO' AND DATE(o.delivery_datetime) = CURRENT_DATE)
    )`;
  }

  const query = `
    SELECT
      o.id, o.order_number, o.order_status,
      o.delivery_address, o.delivery_reference,
      o.latitude, o.longitude, o.total, o.payment_method,
      o.order_datetime, o.scheduled_at, o.assignment_datetime, o.arrived_at,
      o.payment_preregistered_by, o.payment_preregistered_at,
      o.payment_preregistered_details,
      o.exchange_preregistered_by, o.exchange_preregistered_at,
      o.exchange_preregistered_details,
      o.preregistration_notes,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.ganagas_balance,
      c.pending_debt,
      c.credit_limit,
      c.payment_behavior AS customer_payment_behavior,
      c.risk_reason AS customer_risk_reason,
      pu.full_name AS payment_preregistered_by_name,
      eu.full_name AS exchange_preregistered_by_name,
      ${ORDER_ORIGIN_COLUMNS},
      ${appPaymentColumn('o')},
      COALESCE(
        (SELECT json_agg(json_build_object(
          'id', od.id,
          'product_id', od.product_id,
          'product_name', p.name,
          'product_type', p.product_type,
          'image_path', p.image_path,
          'quantity', od.quantity,
          'unit_price', od.unit_price,
          'subtotal', od.subtotal,
          'is_exchange', od.is_exchange,
          'is_exchangeable', p.is_exchangeable,
          'includes_container', od.includes_container,
          'container_price', od.container_price,
          'container_subtotal', od.container_subtotal,
          'warehouse_id', od.warehouse_id,
          -- Vacíos registrados al confirmar la entrega (historial del repartidor)
          'empty_received', COALESCE(od.empty_received, 0),
          'extra_returned', COALESCE(od.extra_returned, 0)
        ))
        FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1),
        '[]'::json
      ) AS details,
      COALESCE(
        (SELECT json_agg(json_build_object(
          'product_id', cl.product_id,
          'product_name', clp.name,
          'product_type', clp.product_type,
          'container_type', cl.container_type,
          'quantity_pending', cl.quantity - cl.quantity_returned
        ))
        FROM customer_loans cl
        LEFT JOIN products clp ON cl.product_id = clp.id
        WHERE cl.customer_id = o.customer_id
          AND cl.debt_type = 'NOS_DEBEN'
          AND cl.status IN (1, 2)
          AND (cl.quantity - cl.quantity_returned) > 0),
        '[]'::json
      ) AS customer_pending_loans
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    LEFT JOIN users pu ON o.payment_preregistered_by = pu.id
    LEFT JOIN users eu ON o.exchange_preregistered_by = eu.id
    ${ORDER_ORIGIN_JOIN}
    ${whereClause}
    ORDER BY
      CASE WHEN o.order_status = 'ENTREGADO' THEN 1 ELSE 0 END,
      o.order_datetime DESC
  `;
  const result = await pool.query(query, params);

  // Obtener pagos para cada pedido (si está entregado)
  const ordersWithPayments = await Promise.all(
    result.rows.map(async (order) => {
      let payments = [];
      if (order.order_status === 'ENTREGADO') {
        payments = await orderPaymentModel.getByOrderId(order.id);
      }

      return {
        ...order,
        payments: payments,
        has_preregistration: !!(order.payment_preregistered_by || order.exchange_preregistered_by),
        preregistration_info: (order.payment_preregistered_by || order.exchange_preregistered_by) ? {
          payment: order.payment_preregistered_by ? {
            by_user_id: order.payment_preregistered_by,
            by_user_name: order.payment_preregistered_by_name,
            at: order.payment_preregistered_at,
            details: order.payment_preregistered_details
          } : null,
          exchange: order.exchange_preregistered_by ? {
            by_user_id: order.exchange_preregistered_by,
            by_user_name: order.exchange_preregistered_by_name,
            at: order.exchange_preregistered_at,
            details: order.exchange_preregistered_details
          } : null,
          notes: order.preregistration_notes
        } : null
      };
    })
  );

  return ordersWithPayments;
};

/**
 * Obtener pedidos que pueden ser pre-registrados
 * Para que gerentes/base vean qué pedidos pueden pre-registrar
 */
const getOrdersForPreregistration = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    deliverer_id,
    search
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE o.status = 1 AND o.order_status IN ('ASIGNADO', 'EN_CAMINO')`;
  const params = [];
  let paramIndex = 1;

  if (deliverer_id) {
    whereClause += ` AND o.deliverer_id = $${paramIndex++}`;
    params.push(deliverer_id);
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  if (search) {
    const addParam = (value) => {
      params.push(value);
      return `$${paramIndex++}`;
    };
    const haystack = searchHaystackSql('o.order_number', customerSearchColumns('u', 'c'));
    searchConditions(search, addParam, haystack).forEach((condition) => {
      whereClause += ` AND ${condition}`;
    });
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const query = `
    SELECT
      o.id, o.order_number, o.customer_id, o.deliverer_id,
      o.order_status, o.delivery_address, o.delivery_reference,
      o.total, o.payment_method,
      o.order_datetime, o.scheduled_at, o.assignment_datetime,
      o.payment_preregistered_by IS NOT NULL AS has_payment_preregistered,
      o.exchange_preregistered_by IS NOT NULL AS has_exchange_preregistered,
      o.payment_preregistered_details,
      o.exchange_preregistered_details,
      o.preregistration_notes,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      du.full_name AS deliverer_name,
      pu.full_name AS payment_preregistered_by_name,
      COALESCE(
        (SELECT json_agg(json_build_object(
          'id', od.id,
          'product_id', od.product_id,
          'product_name', p.name,
          'product_type', p.product_type,
          'image_path', p.image_path,
          'quantity', od.quantity,
          'unit_price', od.unit_price,
          'subtotal', od.subtotal,
          'is_exchange', od.is_exchange,
          'is_exchangeable', p.is_exchangeable,
          'includes_container', od.includes_container,
          'container_price', od.container_price,
          'container_subtotal', od.container_subtotal,
          'warehouse_id', od.warehouse_id
        ))
        FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1),
        '[]'::json
      ) AS details
    FROM orders o
    LEFT JOIN customers c ON o.customer_id = c.id
    LEFT JOIN users u ON c.user_id = u.id
    LEFT JOIN users du ON o.deliverer_id = du.id
    LEFT JOIN users pu ON o.payment_preregistered_by = pu.id
    ${whereClause}
    ORDER BY o.order_datetime ASC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Limpiar pre-registro de un pedido
 * Usado si se necesita cancelar el pre-registro
 */
const clearPreregistration = async (orderId, userId) => {
  const query = `
    UPDATE orders
    SET payment_preregistered_by = NULL,
        payment_preregistered_at = NULL,
        payment_preregistered_details = NULL,
        exchange_preregistered_by = NULL,
        exchange_preregistered_at = NULL,
        exchange_preregistered_details = NULL,
        preregistration_notes = NULL,
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND order_status IN ('ASIGNADO', 'EN_CAMINO')
    RETURNING *
  `;
  const result = await pool.query(query, [orderId, userId]);

  if (result.rows.length === 0) {
    throw new Error('Pedido no encontrado o no se puede limpiar el pre-registro');
  }

  return {
    success: true,
    message: 'Pre-registro eliminado exitosamente'
  };
};

/**
 * Obtener pedidos disponibles para autoasignacion por repartidores
 * Retorna pedidos en estado CONFIRMADO que no tienen repartidor asignado
 */
const getAvailableForSelfAssign = async () => {
  const query = `
    SELECT
      o.id, o.order_number, o.order_status,
      o.delivery_address, o.delivery_reference,
      o.latitude, o.longitude, o.total, o.payment_method,
      o.order_datetime, o.scheduled_at, o.confirmation_datetime, o.notes,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.ganagas_balance,
      c.pending_debt,
      c.credit_limit,
      c.payment_behavior AS customer_payment_behavior,
      c.risk_reason AS customer_risk_reason,
      ${ORDER_ORIGIN_COLUMNS},
      ${appPaymentColumn('o')},
      COALESCE(
        (SELECT json_agg(json_build_object(
          'id', od.id,
          'product_id', od.product_id,
          'product_name', p.name,
          'product_type', p.product_type,
          'image_path', p.image_path,
          'quantity', od.quantity,
          'unit_price', od.unit_price,
          'subtotal', od.subtotal,
          'is_exchange', od.is_exchange,
          'is_exchangeable', p.is_exchangeable,
          'includes_container', od.includes_container,
          'container_price', od.container_price,
          'container_subtotal', od.container_subtotal,
          'warehouse_id', od.warehouse_id
        ))
        FROM order_details od
        JOIN products p ON od.product_id = p.id
        WHERE od.order_id = o.id AND od.status = 1),
        '[]'::json
      ) AS details
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    ${ORDER_ORIGIN_JOIN}
    WHERE o.order_status = 'CONFIRMADO'
      AND o.deliverer_id IS NULL
      AND o.status = 1
    ORDER BY o.order_datetime DESC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Autoasignacion de pedido por repartidor
 * Permite que un repartidor se asigne a si mismo un pedido CONFIRMADO
 */
const selfAssign = async (orderId, delivererId) => {
  // Verificar que el usuario es repartidor activo
  const delivererQuery = `
    SELECT u.id FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE u.id = $1 AND r.code = 'REPARTIDOR' AND u.status = 'active'
  `;
  const delivererResult = await pool.query(delivererQuery, [delivererId]);

  if (delivererResult.rows.length === 0) {
    throw new Error('No tienes permisos de repartidor o tu cuenta esta inactiva');
  }

  // Verificar que el pedido esta en CONFIRMADO y sin repartidor
  const checkQuery = `
    SELECT id, order_number, order_status, deliverer_id
    FROM orders
    WHERE id = $1 AND status = 1
  `;
  const checkResult = await pool.query(checkQuery, [orderId]);
  const order = checkResult.rows[0];

  if (!order) {
    throw new Error('Pedido no encontrado');
  }

  if (order.order_status !== 'CONFIRMADO') {
    throw new Error(`El pedido no esta disponible para asignacion. Estado actual: ${order.order_status}`);
  }

  if (order.deliverer_id) {
    throw new Error('Este pedido ya fue tomado por otro repartidor');
  }

  if (await hasAppPaymentInReview(orderId)) {
    throw new Error('Este pedido tiene un pago desde la App en verificación. Podrás tomarlo cuando Gerencia lo verifique.');
  }

  // Asignar el pedido al repartidor
  const query = `
    UPDATE orders
    SET deliverer_id = $2,
        order_status = 'ASIGNADO',
        assignment_datetime = NOW(),
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1 AND order_status = 'CONFIRMADO' AND deliverer_id IS NULL
      AND ${APP_PAYMENT_IN_REVIEW_SQL('orders')}
    RETURNING *
  `;
  const result = await pool.query(query, [orderId, delivererId]);

  if (result.rows.length === 0) {
    throw new Error('No se pudo asignar el pedido. Puede que ya haya sido tomado por otro repartidor');
  }

  const assignedOrder = result.rows[0];

  // Notificar al cliente que su pedido ya tiene repartidor (push FCM + WebSocket)
  notificationService.notifyOrderAssigned(assignedOrder).catch(err => {
    console.error('Error notificando autoasignacion al cliente:', err);
  });

  return assignedOrder;
};

/**
 * Eliminar pedido (soft delete)
 * Cambia el estado del pedido a DELETED
 * Solo permite eliminar pedidos que no esten ENTREGADOS
 * Reintegra stock y saldo GANAGAS si fueron descontados previamente
 */
const softDelete = async (id, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const checkQuery = `
      SELECT o.id, o.order_number, o.order_status, o.customer_id, o.ganagas_balance_used
      FROM orders o
      WHERE o.id = $1 AND o.status = 1
    `;
    const checkResult = await client.query(checkQuery, [id]);
    const order = checkResult.rows[0];

    if (!order) {
      throw new Error('Pedido no encontrado');
    }

    if (order.order_status === 'ENTREGADO') {
      throw new Error('No se puede eliminar un pedido que ya fue entregado');
    }

    if (order.order_status === 'DELETED') {
      throw new Error('El pedido ya fue eliminado');
    }

    // Si el pedido NO está ya cancelado, reintegrar recursos antes de eliminar
    if (order.order_status !== 'CANCELADO') {
      // Obtener almacén principal como fallback
      const mainWarehouseQuery = await client.query(
        "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
      );
      const mainWarehouseId = mainWarehouseQuery.rows[0]?.id;

      // Verificar si el stock fue descontado previamente
      const existingSalidas = await client.query(
        `SELECT COUNT(*) as count FROM inventory_movements
         WHERE order_id = $1 AND movement_type = 'SALIDA'`,
        [id]
      );
      const hasStockDeducted = parseInt(existingSalidas.rows[0].count) > 0;

      // Solo reintegrar stock si realmente fue descontado
      if (hasStockDeducted && mainWarehouseId) {
        const detailsQuery = `
          SELECT od.product_id, od.quantity, od.warehouse_id, p.product_type
          FROM order_details od
          JOIN products p ON od.product_id = p.id
          WHERE od.order_id = $1 AND od.status = 1
        `;
        const detailsResult = await client.query(detailsQuery, [id]);

        for (const detail of detailsResult.rows) {
          const targetWarehouseId = detail.warehouse_id || mainWarehouseId;
          const isAccesorioDetail = isUnitProductType(detail.product_type);
          await inventoryService.updateStock({
            product_id: detail.product_id,
            warehouse_id: targetWarehouseId,
            movement_type: 'ENTRADA',
            quantity: parseFloat(detail.quantity),
            quantity_full: isAccesorioDetail ? 0 : parseInt(detail.quantity),
            quantity_empty: 0,
            order_id: id,
            reason: `Reintegro por eliminación de pedido ${order.order_number}`
          }, userId, client);
        }
      }

      // Reintegrar saldo GANAGAS si se usó en este pedido
      const ganagasUsedInOrder = parseFloat(order.ganagas_balance_used) || 0;
      if (ganagasUsedInOrder > 0) {
        const customerResult = await client.query(
          'SELECT ganagas_balance FROM customers WHERE id = $1',
          [order.customer_id]
        );
        const previousBalance = parseFloat(customerResult.rows[0]?.ganagas_balance) || 0;
        const newBalance = previousBalance + ganagasUsedInOrder;

        await client.query(
          'UPDATE customers SET ganagas_balance = ganagas_balance + $1 WHERE id = $2',
          [ganagasUsedInOrder, order.customer_id]
        );

        await client.query(`
          INSERT INTO ganagas_movements (
            customer_id, bonus_type, amount, previous_balance, new_balance,
            order_id, description, status, user_id_register
          ) VALUES ($1, 'AJUSTE_MANUAL', $2::numeric, $3::numeric, $4::numeric, $5, $6, 1, $7)
        `, [
          order.customer_id,
          ganagasUsedInOrder,
          previousBalance,
          newBalance,
          id,
          `Reintegro por eliminación de pedido ${order.order_number}`,
          userId
        ]);
      }
    }

    const query = `
      UPDATE orders
      SET order_status = 'DELETED',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING *
    `;
    const result = await client.query(query, [id, userId]);

    await client.query('COMMIT');

    return {
      success: true,
      message: `Pedido ${order.order_number} eliminado exitosamente`,
      data: result.rows[0]
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  generateOrderNumber,
  getAll,
  getDispatchCounts,
  getCalendar,
  getById,
  create,
  createFromPortal,
  confirm,
  assign,
  assignWarehouse,
  markInTransit,
  markArrived,
  deliver,
  cancel,
  softDelete,
  getByDeliverer,
  getPending,
  getPendingCount,
  getCountByStatus,
  getByCustomer,
  getSummary,
  getDeliverers,
  getCylinderExchangesByDeliverer,
  getCylinderExchangeSummary,
  preregisterPaymentAndExchange,
  getByDelivererWithPreregistration,
  getOrdersForPreregistration,
  clearPreregistration,
  getAvailableForSelfAssign,
  selfAssign
};
