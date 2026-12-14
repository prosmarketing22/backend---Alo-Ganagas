const pool = require('../config/db');
const customerModel = require('./customerModel');
const customerHistoryModel = require('./customerHistoryModel');
const customerKitchenBalloonModel = require('./customerKitchenBalloonModel');
const { appPaymentColumn } = require('./sqlFragments/appPayment');

/**
 * Obtener resumen de cuenta del cliente
 * Incluye: saldo GANAGAS, pedidos, referidos, envases prestados
 */
const getSummary = async (userId) => {
  // Obtener datos del cliente desde user_id
  const customerQuery = `
    SELECT
      c.id,
      c.ganagas_balance,
      c.pending_debt,
      c.active_referrals_count,
      c.referral_code,
      c.can_request_maintenance,
      c.maintenance_purchase_count,
      c.last_maintenance_date,
      c.address,
      c.district,
      c.reference,
      c.latitude,
      c.longitude,
      u.full_name,
      u.email,
      u.phone,
      u.birth_date
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.user_id = $1 AND c.status = 'active'
  `;
  const customerResult = await pool.query(customerQuery, [userId]);

  if (customerResult.rows.length === 0) {
    return null;
  }

  const customer = customerResult.rows[0];

  // Contar pedidos totales y recientes
  const ordersQuery = `
    SELECT
      COUNT(*) AS total_orders,
      COUNT(CASE WHEN order_status = 'PENDIENTE' THEN 1 END) AS pending_orders,
      COUNT(CASE WHEN order_status = 'EN_CAMINO' THEN 1 END) AS in_transit_orders
    FROM orders
    WHERE customer_id = $1 AND status != 0
  `;
  const ordersResult = await pool.query(ordersQuery, [customer.id]);
  const ordersStats = ordersResult.rows[0];

  // Contar envases prestados (customer_loans pendientes) desglosados por tipo
  const loansQuery = `
    SELECT
      COALESCE(SUM(cl.quantity - cl.quantity_returned), 0) AS total_containers_on_loan,
      COALESCE(SUM(CASE WHEN cl.container_type = 'BALON_GAS' THEN cl.quantity - cl.quantity_returned ELSE 0 END), 0) AS pending_gas_balloons,
      COALESCE(SUM(CASE WHEN cl.container_type = 'BIDON_AGUA' THEN cl.quantity - cl.quantity_returned ELSE 0 END), 0) AS pending_water_containers
    FROM customer_loans cl
    LEFT JOIN products p ON cl.product_id = p.id
    WHERE cl.customer_id = $1 AND cl.status IN (1, 2)
  `;
  const loansResult = await pool.query(loansQuery, [customer.id]);
  const loansStats = loansResult.rows[0];

  // Contar notificaciones no leídas
  const notificationsQuery = `
    SELECT COUNT(*) AS unread_notifications
    FROM notifications
    WHERE user_id = $1 AND is_read = false AND status = 'active'
  `;
  const notificationsResult = await pool.query(notificationsQuery, [userId]);
  const notificationsStats = notificationsResult.rows[0];

  // Obtener último pedido
  const lastOrderQuery = `
    SELECT
      id,
      order_number,
      order_status AS status,
      total,
      order_datetime AS created_at,
      scheduled_at
    FROM orders
    WHERE customer_id = $1 AND status != 0
    ORDER BY order_datetime DESC
    LIMIT 1
  `;
  const lastOrderResult = await pool.query(lastOrderQuery, [customer.id]);
  const lastOrder = lastOrderResult.rows.length > 0 ? lastOrderResult.rows[0] : null;

  // Obtener configuraciones: saldo GANAGAS minimo y pedidos requeridos para mantenimiento
  const configQuery = `
    SELECT key, value FROM configurations
    WHERE key IN ('MINIMO_USO_SALDO', 'PURCHASES_FOR_MAINTENANCE') AND status = 'active'
  `;
  const configResult = await pool.query(configQuery);
  const configs = {};
  configResult.rows.forEach(row => { configs[row.key] = row.value; });
  const minBalance = parseFloat(configs['MINIMO_USO_SALDO'] || '5');
  const ordersRequiredForMaintenance = parseInt(configs['PURCHASES_FOR_MAINTENANCE'] || '12');

  return {
    customer_id: customer.id,
    full_name: customer.full_name,
    email: customer.email,
    phone: customer.phone,
    birth_date: customer.birth_date,
    referral_code: customer.referral_code,
    address: customer.address,
    district: customer.district,
    reference: customer.reference,
    latitude: customer.latitude ? parseFloat(customer.latitude) : null,
    longitude: customer.longitude ? parseFloat(customer.longitude) : null,
    balance: parseFloat(customer.ganagas_balance),
    ganagas_balance: parseFloat(customer.ganagas_balance),
    pending_debt: parseFloat(customer.pending_debt),
    can_use_ganagas: parseFloat(customer.ganagas_balance) >= minBalance && parseFloat(customer.pending_debt) === 0,
    min_balance_to_use: minBalance,
    total_referrals: parseInt(customer.active_referrals_count),
    active_referrals_count: parseInt(customer.active_referrals_count),
    total_orders: parseInt(ordersStats.total_orders),
    pending_orders: parseInt(ordersStats.pending_orders),
    in_transit_orders: parseInt(ordersStats.in_transit_orders),
    pending_loans: parseInt(loansStats.total_containers_on_loan),
    total_containers_on_loan: parseInt(loansStats.total_containers_on_loan),
    pending_gas_balloons: parseInt(loansStats.pending_gas_balloons),
    pending_water_containers: parseInt(loansStats.pending_water_containers),
    unread_notifications: parseInt(notificationsStats.unread_notifications),
    last_order: lastOrder,
    can_request_maintenance: parseInt(customer.maintenance_purchase_count || 0) >= ordersRequiredForMaintenance,
    maintenance_purchase_count: parseInt(customer.maintenance_purchase_count || 0),
    orders_required_for_maintenance: ordersRequiredForMaintenance,
    last_maintenance_date: customer.last_maintenance_date
  };
};

/**
 * Obtener pedidos del cliente con filtros
 */
const getMyOrders = async (customerId, filters = {}) => {
  const {
    page = 1,
    limit = 10,
    order_status,
    date_from,
    date_to,
    scheduled // 'upcoming' = programados aún sin entregar | 'all' = todos los programados
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE o.customer_id = $1 AND o.status != 0 AND o.order_status != 'DELETED'`;
  const params = [customerId];
  let paramIndex = 2;
  let orderBy = 'o.order_datetime DESC';

  if (order_status === 'PENDIENTE') {
    // Para el cliente "Pendiente" = aún no sale a reparto (los del portal nacen CONFIRMADO)
    whereClause += ` AND o.order_status IN ('PENDIENTE', 'CONFIRMADO', 'ASIGNADO')`;
  } else if (order_status) {
    whereClause += ` AND o.order_status = $${paramIndex++}`;
    params.push(order_status);
  }

  if (scheduled === 'upcoming') {
    whereClause += ` AND o.scheduled_at IS NOT NULL AND o.order_status NOT IN ('ENTREGADO', 'CANCELADO')`;
    orderBy = 'o.scheduled_at ASC';
  } else if (scheduled === 'all') {
    whereClause += ` AND o.scheduled_at IS NOT NULL`;
    // Próximas entregas primero (la más cercana arriba) y luego el historial
    orderBy = `CASE WHEN o.order_status IN ('ENTREGADO', 'CANCELADO') THEN 1 ELSE 0 END,
      CASE WHEN o.order_status IN ('ENTREGADO', 'CANCELADO') THEN NULL ELSE o.scheduled_at END ASC,
      o.scheduled_at DESC`;
  }

  if (date_from) {
    whereClause += ` AND o.order_datetime >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND o.order_datetime <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM orders o
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query with items count
  const query = `
    SELECT
      o.id,
      o.order_number,
      o.order_status AS status,
      o.subtotal,
      o.discount,
      o.total,
      o.ganagas_balance_used,
      o.amount_paid,
      o.payment_method,
      o.is_credit,
      o.order_datetime AS created_at,
      o.scheduled_at,
      o.delivery_address,
      o.delivery_reference,
      o.delivery_datetime,
      u_deliverer.full_name AS deliverer_name,
      (SELECT COUNT(*) FROM order_details WHERE order_id = o.id AND status = 1) AS items_count,
      ${appPaymentColumn('o')}
    FROM orders o
    LEFT JOIN users u_deliverer ON o.deliverer_id = u_deliverer.id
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
 * Obtener detalle completo de un pedido
 */
const getOrderDetail = async (orderId, customerId) => {
  // Verificar que el pedido pertenece al cliente
  const orderQuery = `
    SELECT
      o.*,
      u_deliverer.full_name AS deliverer_name,
      u_deliverer.phone AS deliverer_phone,
      ${appPaymentColumn('o')}
    FROM orders o
    LEFT JOIN users u_deliverer ON o.deliverer_id = u_deliverer.id
    WHERE o.id = $1 AND o.customer_id = $2 AND o.status != 0
  `;
  const orderResult = await pool.query(orderQuery, [orderId, customerId]);

  if (orderResult.rows.length === 0) {
    return null;
  }

  const order = orderResult.rows[0];

  // Obtener detalles del pedido
  const detailsQuery = `
    SELECT
      d.id,
      d.product_id,
      d.quantity,
      d.unit_price,
      d.subtotal,
      d.includes_container,
      d.container_price,
      d.container_subtotal,
      d.is_exchange,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.image_path,
      b.name AS brand_name
    FROM order_details d
    JOIN products p ON d.product_id = p.id
    LEFT JOIN brands b ON p.brand_id = b.id
    WHERE d.order_id = $1 AND d.status = 1
  `;
  const detailsResult = await pool.query(detailsQuery, [orderId]);

  return {
    id: order.id,
    order_number: order.order_number,
    status: order.order_status,
    subtotal: order.subtotal,
    discount: order.discount,
    total: order.total,
    ganagas_balance_used: order.ganagas_balance_used,
    amount_paid: order.amount_paid,
    payment_method: order.payment_method,
    is_credit: order.is_credit,
    created_at: order.order_datetime,
    scheduled_at: order.scheduled_at,
    notes: order.notes,
    delivery_address: order.delivery_address,
    delivery_reference: order.delivery_reference,
    delivery_datetime: order.delivery_datetime,
    deliverer_name: order.deliverer_name,
    deliverer_phone: order.deliverer_phone,
    app_payment: order.app_payment || null,
    items: detailsResult.rows
  };
};

/**
 * Obtener envases prestados del cliente
 */
const getMyLoans = async (customerId) => {
  const query = `
    SELECT
      cl.id,
      cl.quantity AS quantity_loaned,
      cl.quantity_returned,
      (cl.quantity - cl.quantity_returned) AS quantity_pending,
      cl.loan_date AS created_at,
      p.name AS product_name,
      CASE
        WHEN cl.quantity_returned = 0 THEN 'PENDIENTE'
        WHEN cl.quantity_returned > 0 AND cl.quantity_returned < cl.quantity THEN 'PARCIAL'
        WHEN cl.quantity_returned = cl.quantity THEN 'DEVUELTO'
        ELSE 'PENDIENTE'
      END AS status
    FROM customer_loans cl
    LEFT JOIN products p ON cl.product_id = p.id
    LEFT JOIN orders o ON cl.order_id = o.id
    WHERE cl.customer_id = $1
      AND cl.status IN (1, 2)
      AND (cl.quantity - cl.quantity_returned) > 0
    ORDER BY cl.loan_date DESC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

/**
 * Obtener saldo GANAGAS e historial del cliente
 */
const getMyGanagas = async (customerId, filters = {}) => {
  const {
    page = 1,
    limit = 20,
    bonus_type,
    date_from,
    date_to
  } = filters;

  const offset = (page - 1) * limit;

  // Obtener saldo actual
  const balanceQuery = `
    SELECT ganagas_balance FROM customers WHERE id = $1
  `;
  const balanceResult = await pool.query(balanceQuery, [customerId]);
  const balance = parseFloat(balanceResult.rows[0]?.ganagas_balance || 0);

  // Obtener historial con filtros
  let whereClause = `WHERE gm.customer_id = $1 AND gm.status = 1`;
  const params = [customerId];
  let paramIndex = 2;

  if (bonus_type) {
    whereClause += ` AND gm.bonus_type = $${paramIndex++}`;
    params.push(bonus_type);
  }

  if (date_from) {
    whereClause += ` AND gm.date_time_register >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND gm.date_time_register <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM ganagas_movements gm
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query
  const historyQuery = `
    SELECT
      gm.id,
      gm.bonus_type,
      gm.amount,
      gm.previous_balance,
      gm.new_balance,
      gm.description,
      gm.date_time_register,
      o.order_number
    FROM ganagas_movements gm
    LEFT JOIN orders o ON gm.order_id = o.id
    ${whereClause}
    ORDER BY gm.date_time_register DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const historyResult = await pool.query(historyQuery, params);

  return {
    balance,
    history: historyResult.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener referidos del cliente
 * Incluye created_at e is_active para compatibilidad con el frontend
 */
const getMyReferrals = async (customerId) => {
  const query = `
    SELECT
      c.id,
      u.full_name,
      u.phone,
      c.first_purchase_date,
      c.ganagas_balance,
      c.date_time_registration AS created_at,
      (c.status = 'active') AS is_active,
      COUNT(o.id) AS total_orders
    FROM customers c
    JOIN users u ON c.user_id = u.id
    LEFT JOIN orders o ON c.id = o.customer_id AND o.status != 0
    WHERE c.referrer_id = $1
    GROUP BY c.id, u.full_name, u.phone, c.first_purchase_date, c.ganagas_balance, c.date_time_registration, c.status
    ORDER BY c.date_time_registration DESC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

/**
 * Obtener codigo de referido del cliente
 * Devuelve 'code' para compatibilidad con el frontend
 */
const getReferralCode = async (customerId) => {
  const query = `
    SELECT
      c.referral_code AS code,
      c.active_referrals_count,
      u.full_name
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.id = $1
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows[0];
};

/**
 * Actualizar perfil del cliente (datos de usuario y cliente).
 * Los cambios que hace el propio cliente desde la app quedan en su historial.
 */
const updateProfile = async (userId, data) => {
  const { full_name, phone, email, birth_date, address, district, reference } = data;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const customerRow = await client.query('SELECT id FROM customers WHERE user_id = $1', [userId]);
    const customerId = customerRow.rows[0]?.id || null;
    const before = customerId ? await customerModel.getAuditSnapshot(client, customerId, { lock: true }) : null;

    // Actualizar datos de usuario
    const userFields = [];
    const userParams = [];
    let userParamIndex = 1;

    if (full_name !== undefined) {
      userFields.push(`full_name = $${userParamIndex++}`);
      userParams.push(full_name);
    }

    if (phone !== undefined) {
      userFields.push(`phone = $${userParamIndex++}`);
      userParams.push(phone);
    }

    if (email !== undefined) {
      userFields.push(`email = $${userParamIndex++}`);
      userParams.push(email);
    }

    if (birth_date !== undefined) {
      userFields.push(`birth_date = $${userParamIndex++}`);
      userParams.push(birth_date);
    }

    let userResult = null;
    if (userFields.length > 0) {
      userParams.push(userId);
      const userQuery = `
        UPDATE users
        SET ${userFields.join(', ')}
        WHERE id = $${userParamIndex}
        RETURNING *
      `;
      userResult = await client.query(userQuery, userParams);
    }

    // Actualizar datos de cliente (address, district, reference)
    const customerFields = [];
    const customerParams = [];
    let customerParamIndex = 1;

    if (address !== undefined) {
      customerFields.push(`address = $${customerParamIndex++}`);
      customerParams.push(address);
    }

    if (district !== undefined) {
      customerFields.push(`district = $${customerParamIndex++}`);
      customerParams.push(district);
    }

    if (reference !== undefined) {
      customerFields.push(`reference = $${customerParamIndex++}`);
      customerParams.push(reference);
    }

    let customerResult = null;
    if (customerFields.length > 0) {
      customerParams.push(userId);
      const customerQuery = `
        UPDATE customers
        SET ${customerFields.join(', ')}
        WHERE user_id = $${customerParamIndex}
        RETURNING *
      `;
      customerResult = await client.query(customerQuery, customerParams);
    }

    if (before) {
      const after = await customerModel.getAuditSnapshot(client, customerId);
      const changes = customerHistoryModel.diff(before, after);
      if (changes.length > 0) {
        await customerHistoryModel.log(client, {
          customerId,
          action: customerHistoryModel.ACTIONS.EDICION,
          changes,
          actor: { id: userId, role_code: 'CLIENTE' },
          source: customerHistoryModel.SOURCES.PORTAL
        });
      }
    }

    await client.query('COMMIT');

    return {
      user: userResult?.rows[0] || null,
      customer: customerResult?.rows[0] || null
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Solicitar mantenimiento (marca flag para que admin gestione)
 */
const requestMaintenance = async (customerId, description) => {
  const configQuery = `
    SELECT value FROM configurations
    WHERE key = 'PURCHASES_FOR_MAINTENANCE' AND status = 'active'
  `;
  const configResult = await pool.query(configQuery);
  const ordersRequired = parseInt(configResult.rows[0]?.value || '12');

  const checkQuery = `
    SELECT maintenance_purchase_count FROM customers WHERE id = $1
  `;
  const checkResult = await pool.query(checkQuery, [customerId]);

  const purchaseCount = parseInt(checkResult.rows[0]?.maintenance_purchase_count || 0);
  if (!checkResult.rows[0] || purchaseCount < ordersRequired) {
    throw new Error('No puedes solicitar mantenimiento en este momento');
  }

  // Generar número de solicitud
  const year = new Date().getFullYear();
  const prefix = `MR${year}`;
  const numResult = await pool.query(
    `SELECT request_number FROM maintenance_requests WHERE request_number LIKE $1 ORDER BY request_number DESC LIMIT 1`,
    [`${prefix}%`]
  );
  let nextNumber = 1;
  if (numResult.rows.length > 0) {
    nextNumber = parseInt(numResult.rows[0].request_number.replace(prefix, '')) + 1;
  }
  const requestNumber = `${prefix}${nextNumber.toString().padStart(5, '0')}`;

  // Insertar solicitud en maintenance_requests
  const insertQuery = `
    INSERT INTO maintenance_requests (
      customer_id, request_number, request_type, description,
      priority, status
    ) VALUES ($1, $2, 'CORRECTIVO', $3, 'NORMAL', 'PENDIENTE')
    RETURNING *
  `;
  const result = await pool.query(insertQuery, [customerId, requestNumber, description || null]);

  return result.rows[0];
};

/**
 * Obtener documentos OSINERGMIN publicados (para clientes)
 */
const getOsinergminDocuments = async () => {
  const query = `
    SELECT
      id,
      title,
      description,
      original_filename AS file_name,
      mime_type AS file_type,
      file_size,
      display_order,
      date_time_registration AS created_at
    FROM osinergmin_documents
    WHERE status = 'active' AND is_published = true
    ORDER BY display_order ASC, date_time_registration DESC
  `;

  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener productos disponibles para el cliente
 * Incluye precios especiales si existen
 */
const getAvailableProducts = async (customerId) => {
  const query = `
    SELECT
      p.id,
      p.code,
      p.name,
      p.product_type,
      p.balloon_type,
      p.is_exchangeable,
      p.capacity,
      p.available_stock,
      p.container_price,
      p.image_path,
      p.description,
      p.brand_id,
      p.unit_id,
      mu.name AS unit_name,
      mu.abbreviation AS unit_abbreviation,
      mu.allows_decimals AS unit_allows_decimals,
      b.name AS brand,
      COALESCE(sp.price, p.sale_price) AS price,
      p.sale_price AS regular_price,
      sp.price AS special_price
    FROM products p
    LEFT JOIN brands b ON p.brand_id = b.id
    LEFT JOIN measurement_units mu ON p.unit_id = mu.id
    LEFT JOIN special_prices sp ON sp.product_id = p.id
      AND sp.customer_id = $1 AND sp.status = 'active'
    WHERE p.status = 'active'
    ORDER BY
      CASE WHEN p.available_stock > 0 THEN 0 ELSE 1 END,
      p.product_type, b.name, p.name
  `;

  const result = await pool.query(query, [customerId]);

  // Balones que usa el cliente por cocina (los configura Gerencia). Es solo una etiqueta:
  // si la consulta fallara, la tienda se muestra igual, sin la etiqueta.
  let kitchensByProduct = new Map();
  try {
    kitchensByProduct = await customerKitchenBalloonModel.getKitchensByProduct(customerId);
  } catch (error) {
    console.error('No se pudieron leer los balones por cocina del cliente:', error.message);
  }

  return result.rows.map(product => ({
    id: product.id,
    code: product.code,
    name: product.name,
    description: product.description || null,
    brand: product.brand,
    brand_id: product.brand_id,
    product_type: product.product_type,
    balloon_type: product.balloon_type,
    is_exchangeable: product.is_exchangeable,
    capacity: product.capacity ? parseFloat(product.capacity) : null,
    price: parseFloat(product.price),
    regular_price: parseFloat(product.regular_price),
    special_price: product.special_price ? parseFloat(product.special_price) : null,
    has_special_price: !!product.special_price,
    stock: parseFloat(product.available_stock || 0),
    container_price: product.container_price ? parseFloat(product.container_price) : 0,
    image_path: product.image_path || null,
    unit_name: product.unit_name || null,
    unit_abbreviation: product.unit_abbreviation || null,
    unit_allows_decimals: product.unit_allows_decimals || false,
    // «BALÓN QUE USAS»: cocinas del cliente que usan este balón (vacío = no lo usa)
    is_usual_balloon: kitchensByProduct.has(product.id),
    usual_kitchens: kitchensByProduct.get(product.id) || []
  }));
};

/**
 * Obtener formas de ganar puntos GANAGAS con valores configurados
 * Devuelve las diferentes formas de acumular puntos segun configuracion del admin
 */
const getWaysToEarn = async () => {
  // Obtener configuraciones de bonos
  const configQuery = `
    SELECT key, value, description FROM configurations
    WHERE key IN (
      'BONO_PATROCINIO',
      'BONO_DIEZ_REFERIDOS',
      'BONO_CUMPLEANOS',
      'PURCHASES_FOR_MAINTENANCE'
    ) AND status = 'active'
  `;
  const configResult = await pool.query(configQuery);

  const configs = {};
  configResult.rows.forEach(row => {
    configs[row.key] = {
      value: row.value,
      description: row.description
    };
  });

  // Obtener ejemplo de puntos por producto (promedio o rango)
  const pointsQuery = `
    SELECT
      MIN(puntos_cliente) AS min_points,
      MAX(puntos_cliente) AS max_points,
      AVG(puntos_cliente) AS avg_points
    FROM products
    WHERE status = 'active' AND puntos_cliente > 0
  `;
  const pointsResult = await pool.query(pointsQuery);
  const productPoints = pointsResult.rows[0];

  // Construir array de formas de ganar puntos
  const waysToEarn = [
    {
      id: 'recompensas_compras',
      icon: 'shopping_cart',
      title: 'Recompensas por tus compras',
      subtitle: 'Compra y gana automáticamente',
      description: 'Cada producto que adquieras te genera recompensas que se acumulan en tu cuenta.',
      value: productPoints.avg_points > 0
        ? `S/ ${parseFloat(productPoints.min_points).toFixed(2)} - S/ ${parseFloat(productPoints.max_points).toFixed(2)}`
        : 'Variable por producto',
      valueType: 'range',
      color: 'green',
      isActive: true
    },
    {
      id: 'bono_invitar_amigos',
      icon: 'person_add',
      title: 'Bono por invitar amigos',
      subtitle: 'Gana por cada nuevo recomendado',
      description: 'Recibe un bono especial cuando tu invitado realice su primera compra.',
      value: configs.BONO_PATROCINIO
        ? `S/ ${parseFloat(configs.BONO_PATROCINIO.value).toFixed(2)}`
        : 'No configurado',
      valueType: 'fixed',
      color: 'blue',
      isActive: !!configs.BONO_PATROCINIO
    },
    {
      id: 'recompensas_referidos',
      icon: 'repeat',
      title: 'Recompensas continuas por tus referidos',
      subtitle: 'Gana cada vez que ellos compren',
      description: 'Obtén las mismas recompensas que generen tus recomendados en cada pedido.',
      value: 'Igual al bono del referido',
      valueType: 'match',
      color: 'purple',
      isActive: true
    },
    {
      id: 'bono_equipo_activo',
      icon: 'groups',
      title: 'Bono por equipo activo',
      subtitle: 'Premio especial por 10 recomendados activos',
      description: 'Al llegar a 10 personas comprando contigo, recibes un bono adicional exclusivo.',
      value: configs.BONO_DIEZ_REFERIDOS
        ? `S/ ${parseFloat(configs.BONO_DIEZ_REFERIDOS.value).toFixed(2)}`
        : 'No configurado',
      valueType: 'fixed',
      color: 'amber',
      isActive: !!configs.BONO_DIEZ_REFERIDOS
    },
    {
      id: 'regalo_cumpleanos',
      icon: 'cake',
      title: 'Regalo de cumpleaños ALOGANAGAS',
      subtitle: 'Celebramos contigo',
      description: 'Recibe un bono especial para usar como descuento en el mes de tu cumpleaños.',
      value: configs.BONO_CUMPLEANOS
        ? `S/ ${parseFloat(configs.BONO_CUMPLEANOS.value).toFixed(2)}`
        : 'No configurado',
      valueType: 'fixed',
      color: 'pink',
      isActive: !!configs.BONO_CUMPLEANOS
    },
    {
      id: 'mantenimiento_cocina',
      icon: 'build',
      title: 'Mantenimiento de cocina sin costo',
      subtitle: 'Beneficio exclusivo para clientes frecuentes',
      description: 'Al completar tus primeras compras, accede para solicitar el mantenimiento de tu cocina totalmente gratis.',
      value: configs.PURCHASES_FOR_MAINTENANCE
        ? `${configs.PURCHASES_FOR_MAINTENANCE.value} compras`
        : 'No configurado',
      valueType: 'milestone',
      color: 'cyan',
      isActive: !!configs.PURCHASES_FOR_MAINTENANCE
    }
  ];

  // Filtrar solo los activos
  return waysToEarn.filter(way => way.isActive);
};

module.exports = {
  getSummary,
  getMyOrders,
  getOrderDetail,
  getMyLoans,
  getMyGanagas,
  getMyReferrals,
  getReferralCode,
  updateProfile,
  requestMaintenance,
  getOsinergminDocuments,
  getAvailableProducts,
  getWaysToEarn
};
