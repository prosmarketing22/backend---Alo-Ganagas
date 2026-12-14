/**
 * Servicio de Compensacion GANAGAS
 * Maneja toda la logica de bonos y saldo del sistema MI GANAGAS
 */

const pool = require('../config/db');
const notificationService = require('./notificationService');
const { isUnitProductType } = require('../utils/productTypes');

/**
 * Obtener valor de configuracion
 */
const getConfigValue = async (key, client = pool) => {
  const result = await client.query(
    "SELECT value FROM configurations WHERE key = $1 AND status = 'active'",
    [key]
  );
  return parseFloat(result.rows[0]?.value || '0');
};

/**
 * Obtener puntos del producto
 * Usa el campo puntos_cliente del producto directamente
 */
const getProductPoints = async (productId, client = pool) => {
  const query = `
    SELECT puntos_cliente FROM products
    WHERE id = $1 AND status = 'active'
  `;
  const result = await client.query(query, [productId]);
  return parseFloat(result.rows[0]?.puntos_cliente || '0');
};

/**
 * Calcular bono arranque segun precio del producto (usando escala)
 * Se usa como fallback si el producto no tiene puntos_cliente definido
 */
const calculateBonusByPrice = async (price, brandId = null, client = pool) => {
  let query = `
    SELECT bonus_amount FROM startup_bonus_scales
    WHERE $1 >= min_price AND $1 <= max_price
      AND status = 'active'
  `;
  const params = [price];

  if (brandId) {
    query += ` AND (brand_id = $2 OR brand_id IS NULL)
               ORDER BY brand_id DESC NULLS LAST LIMIT 1`;
    params.push(brandId);
  } else {
    query += ` AND brand_id IS NULL LIMIT 1`;
  }

  const result = await client.query(query, params);
  return parseFloat(result.rows[0]?.bonus_amount || '0');
};

/**
 * Registrar movimiento de saldo GANAGAS
 */
const registerMovement = async (data, client = pool) => {
  const {
    customer_id,
    bonus_type,
    amount,
    order_id,
    related_customer_id,
    description,
    reward_origin,
    userId
  } = data;

  // Obtener saldo actual del cliente
  const balanceQuery = 'SELECT ganagas_balance FROM customers WHERE id = $1';
  const balanceResult = await client.query(balanceQuery, [customer_id]);
  const previousBalance = parseFloat(balanceResult.rows[0]?.ganagas_balance || 0);
  const newBalance = previousBalance + amount;

  // Registrar movimiento
  // reward_origin solo aplica a ajustes manuales (origen elegido por Gerencia:
  // AJUSTE | PROMOCIONAL | FIDELIDAD); en los bonos automáticos se deriva del tipo.
  const movQuery = `
    INSERT INTO ganagas_movements (
      customer_id, bonus_type, amount, previous_balance, new_balance,
      order_id, related_customer_id, description, status, user_id_register,
      reward_origin
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $10)
    RETURNING *
  `;
  const movResult = await client.query(movQuery, [
    customer_id,
    bonus_type,
    amount,
    previousBalance,
    newBalance,
    order_id || null,
    related_customer_id || null,
    description,
    userId,
    bonus_type === 'AJUSTE_MANUAL' ? (reward_origin || null) : null
  ]);

  // Actualizar saldo del cliente
  await client.query(
    'UPDATE customers SET ganagas_balance = $2 WHERE id = $1',
    [customer_id, newBalance]
  );

  return movResult.rows[0];
};

/**
 * Procesar bonos al entregar un pedido
 * FUNCION PRINCIPAL - Se llama desde deliver() en orderModel.js
 */
const processOrderBonuses = async (orderId, userId, client) => {
  // Obtener pedido con cliente y datos
  const orderQuery = `
    SELECT
      o.*,
      c.id AS cust_id,
      c.referrer_id,
      c.first_purchase_date,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      u.birth_date
    FROM orders o
    JOIN customers c ON o.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE o.id = $1
  `;
  const orderResult = await client.query(orderQuery, [orderId]);
  const order = orderResult.rows[0];

  if (!order) {
    throw new Error('Pedido no encontrado');
  }

  // REGLA IMPORTANTE: Si el cliente uso saldo GANAGAS en esta compra,
  // NO debe generar puntos GANAGAS (ni para el cliente ni comision para patrocinador)
  const usedGanagasBalance = parseFloat(order.ganagas_balance_used) || 0;
  const skipBonusGeneration = usedGanagasBalance > 0;

  if (skipBonusGeneration) {
    console.log(`Pedido ${order.order_number}: No genera puntos GANAGAS porque uso S/${usedGanagasBalance.toFixed(2)} de saldo`);
  }

  // Obtener detalles con productos (incluyendo puntos especiales por cliente si existen)
  const detailsQuery = `
    SELECT
      d.*,
      p.product_type,
      p.brand_id,
      p.sale_price,
      p.puntos_cliente,
      sp.special_points,
      COALESCE(sp.special_points, p.puntos_cliente) as applicable_points
    FROM order_details d
    JOIN products p ON d.product_id = p.id
    LEFT JOIN special_prices sp ON sp.product_id = d.product_id
      AND sp.customer_id = $2
      AND sp.status = 'active'
    WHERE d.order_id = $1 AND d.status = 1
  `;
  const detailsResult = await client.query(detailsQuery, [orderId, order.cust_id]);
  const details = detailsResult.rows;

  const bonusesGranted = [];
  let totalStartupBonus = 0;
  let totalAccessoryBonus = 0;

  // 1. Calcular Bono por cada producto usando puntos especiales si existen, sino puntos_cliente
  for (const detail of details) {
    // Usar puntos especiales del cliente si existen, sino puntos_cliente del producto
    let productPoints = parseFloat(detail.applicable_points || detail.puntos_cliente || 0);

    // Si no tiene puntos definidos, usar escala como fallback
    if (productPoints === 0 && detail.product_type === 'BALON_GAS') {
      productPoints = await calculateBonusByPrice(
        parseFloat(detail.unit_price),
        detail.brand_id,
        client
      );
    }

    const totalBonus = productPoints * detail.quantity;
    totalStartupBonus += totalBonus;

    // Accesorios, limpieza del hogar y bidones para comision del patrocinador
    if (isUnitProductType(detail.product_type) || detail.product_type === 'BIDON_AGUA') {
      totalAccessoryBonus += totalBonus;
    }
  }

  // Registrar Bono Arranque para el cliente
  // Solo si NO uso saldo GANAGAS en esta compra
  if (totalStartupBonus > 0 && !skipBonusGeneration) {
    await registerMovement({
      customer_id: order.cust_id,
      bonus_type: 'BONO_ARRANQUE',
      amount: totalStartupBonus,
      order_id: orderId,
      description: `Bono arranque por pedido ${order.order_number}`,
      userId
    }, client);

    bonusesGranted.push({
      type: 'BONO_ARRANQUE',
      amount: totalStartupBonus,
      beneficiary: 'Cliente'
    });
  }

  // 2. Si tiene referidor, procesar bonos para el patrocinador
  if (order.referrer_id) {
    // Obtener referidor con user_id
    const refQuery = `
      SELECT c.*, c.user_id AS ref_user_id
      FROM customers c
      WHERE c.id = $1 AND c.status = 'active'
    `;
    const refResult = await client.query(refQuery, [order.referrer_id]);
    const referrer = refResult.rows[0];

    if (referrer) {
      // 2a. Bono Patrocinio (solo si es primera compra del referido)
      if (!order.first_purchase_date) {
        const sponsorBonus = await getConfigValue('BONO_PATROCINIO', client);
        if (sponsorBonus > 0) {
          await registerMovement({
            customer_id: referrer.id,
            bonus_type: 'BONO_REFERIDO',
            amount: sponsorBonus,
            order_id: orderId,
            related_customer_id: order.cust_id,
            description: `Bono patrocinio - Primera compra de referido`,
            userId
          }, client);

          bonusesGranted.push({
            type: 'BONO_REFERIDO',
            amount: sponsorBonus,
            beneficiary: 'Patrocinador'
          });

          // Notificar al patrocinador sobre el bono de referido
          notificationService.notifyReferralActivity(
            referrer.ref_user_id,
            `¡Tu referido hizo su primera compra! Has ganado S/${sponsorBonus.toFixed(2)} de bono de patrocinio.`
          ).catch(err => console.error('Error notificando bono referido:', err));
        }
      }

      // 2b. Comision Recurrente (mismo monto que bono arranque del referido)
      // Solo si el referido NO uso saldo GANAGAS en esta compra
      if (totalStartupBonus > 0 && !skipBonusGeneration) {
        await registerMovement({
          customer_id: referrer.id,
          bonus_type: 'BONO_ARRANQUE', // Usar BONO_ARRANQUE como comision
          amount: totalStartupBonus,
          order_id: orderId,
          related_customer_id: order.cust_id,
          description: `Comision recurrente por compra de referido`,
          userId
        }, client);

        bonusesGranted.push({
          type: 'COMISION_RECURRENTE',
          amount: totalStartupBonus,
          beneficiary: 'Patrocinador'
        });

        // Notificar al patrocinador sobre la comision recurrente
        notificationService.notifyGanagasMovement({
          id: orderId,
          amount: totalStartupBonus,
          description: 'Comision recurrente por compra de referido'
        }, referrer.ref_user_id).catch(err => console.error('Error notificando comision:', err));
      }
    }
  }

  // 3. Verificar Bono 10 Referidos para el patrocinador del cliente
  // NOTA: El contador active_referrals_count ya se incrementa al registrar el cliente
  // en authModel.js y customerModel.js, por lo que no se vuelve a incrementar aquí
  // para evitar doble conteo
  if (order.referrer_id && !order.first_purchase_date) {
    // Verificar si alcanza 10 referidos
    const refQuery = `
      SELECT c.active_referrals_count, c.ten_referrals_bonus_claimed, c.user_id AS ref_user_id
      FROM customers c WHERE c.id = $1
    `;
    const refResult = await client.query(refQuery, [order.referrer_id]);
    const ref = refResult.rows[0];

    if (ref && ref.active_referrals_count >= 10 && !ref.ten_referrals_bonus_claimed) {
      const tenBonus = await getConfigValue('BONO_DIEZ_REFERIDOS', client);
      if (tenBonus > 0) {
        await registerMovement({
          customer_id: order.referrer_id,
          bonus_type: 'BONO_10_REFERIDOS',
          amount: tenBonus,
          order_id: orderId,
          description: 'Bono por alcanzar 10 referidos activos',
          userId
        }, client);

        // Marcar como cobrado
        await client.query(`
          UPDATE customers SET ten_referrals_bonus_claimed = true WHERE id = $1
        `, [order.referrer_id]);

        bonusesGranted.push({
          type: 'BONO_10_REFERIDOS',
          amount: tenBonus,
          beneficiary: 'Patrocinador'
        });

        // Notificar al patrocinador sobre el logro de 10 referidos
        notificationService.notifyReferralActivity(
          ref.ref_user_id,
          `¡Felicitaciones! Has alcanzado 10 referidos activos y ganaste S/${tenBonus.toFixed(2)} de bono especial.`
        ).catch(err => console.error('Error notificando bono 10 referidos:', err));
      }
    }
  }

  // 4. Verificar Bono Cumpleaños del cliente
  if (order.birth_date) {
    // Usar zona horaria de Perú para consistencia local/producción
    const todayInPeru = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
    const birthDate = new Date(order.birth_date);

    if (todayInPeru.getMonth() === birthDate.getMonth() &&
        todayInPeru.getDate() === birthDate.getDate()) {
      // Verificar si ya recibio bono este año
      const currentYear = todayInPeru.getFullYear();
      const checkQuery = `
        SELECT id FROM ganagas_movements
        WHERE customer_id = $1
          AND bonus_type = 'BONO_ARRANQUE'
          AND description LIKE '%cumpleaños%'
          AND EXTRACT(YEAR FROM date_time_register) = $2
      `;
      const checkResult = await client.query(checkQuery, [order.cust_id, currentYear]);

      if (checkResult.rows.length === 0) {
        const birthdayBonus = await getConfigValue('BONO_CUMPLEANOS', client);
        if (birthdayBonus > 0) {
          await registerMovement({
            customer_id: order.cust_id,
            bonus_type: 'BONO_ARRANQUE', // Usar BONO_ARRANQUE para cumpleaños
            amount: birthdayBonus,
            order_id: orderId,
            description: 'Feliz cumpleaños de Alo Ganagas',
            userId
          }, client);

          bonusesGranted.push({
            type: 'BONO_CUMPLEANOS',
            amount: birthdayBonus,
            beneficiary: 'Cliente'
          });

          // Obtener user_id del cliente para notificar
          const custUserQuery = `SELECT user_id FROM customers WHERE id = $1`;
          const custUserResult = await client.query(custUserQuery, [order.cust_id]);
          const custUserId = custUserResult.rows[0]?.user_id;

          if (custUserId) {
            notificationService.notifyBirthday(custUserId).catch(err => {
              console.error('Error notificando cumpleaños:', err);
            });
          }
        }
      }
    }
  }

  return bonusesGranted;
};

/**
 * Validar si cliente puede usar saldo
 */
const validateBalanceUsage = async (customerId, amountToUse) => {
  const customerQuery = `
    SELECT ganagas_balance, pending_debt
    FROM customers WHERE id = $1
  `;
  const customerResult = await pool.query(customerQuery, [customerId]);
  const customer = customerResult.rows[0];

  if (!customer) {
    return { valid: false, error: 'Cliente no encontrado' };
  }

  const minBalance = await getConfigValue('MINIMO_USO_SALDO');
  const balance = parseFloat(customer.ganagas_balance);
  const debt = parseFloat(customer.pending_debt);

  if (balance < minBalance) {
    return { valid: false, error: `Saldo minimo para usar: S/${minBalance}` };
  }

  if (debt > 0) {
    return { valid: false, error: 'No puede usar saldo con deuda pendiente' };
  }

  if (amountToUse > balance) {
    return { valid: false, error: 'Monto excede el saldo disponible' };
  }

  return { valid: true, availableBalance: balance };
};

/**
 * Usar saldo GANAGAS (registrar movimiento negativo)
 */
const useBalance = async (data, client = pool) => {
  const { customer_id, amount, order_id, userId } = data;

  // Registrar uso de saldo como movimiento negativo
  return await registerMovement({
    customer_id,
    bonus_type: 'USO_SALDO',
    amount: -Math.abs(amount), // Asegurar que sea negativo
    order_id,
    description: `Uso de saldo en pedido`,
    userId
  }, client);
};

/**
 * Otorgar bono de cumpleaños manualmente
 * Usa zona horaria de Perú (America/Lima) para consistencia local/producción
 */
const grantBirthdayBonus = async (customerId, userId) => {
  // Verificar si ya recibio bono este año (usando zona horaria de Perú)
  const nowInPeru = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
  const currentYear = nowInPeru.getFullYear();
  const checkQuery = `
    SELECT id FROM ganagas_movements
    WHERE customer_id = $1
      AND bonus_type = 'BONO_ARRANQUE'
      AND description LIKE '%cumpleaños%'
      AND EXTRACT(YEAR FROM date_time_register) = $2
  `;
  const checkResult = await pool.query(checkQuery, [customerId, currentYear]);

  if (checkResult.rows.length > 0) {
    throw new Error('El cliente ya recibio su bono de cumpleaños este año');
  }

  const birthdayBonus = await getConfigValue('BONO_CUMPLEANOS');
  if (birthdayBonus <= 0) {
    throw new Error('Bono de cumpleaños no configurado');
  }

  const movement = await registerMovement({
    customer_id: customerId,
    bonus_type: 'BONO_ARRANQUE',
    amount: birthdayBonus,
    description: 'Feliz cumpleaños de Alo Ganagas',
    userId
  });

  // Obtener user_id del cliente para notificar
  const custUserQuery = `SELECT user_id FROM customers WHERE id = $1`;
  const custUserResult = await pool.query(custUserQuery, [customerId]);
  const custUserId = custUserResult.rows[0]?.user_id;

  if (custUserId) {
    notificationService.notifyBirthday(custUserId).catch(err => {
      console.error('Error notificando cumpleaños manual:', err);
    });
  }

  return movement;
};

/**
 * Obtener estadisticas de bonos
 */
const getStatistics = async (dateFrom = null, dateTo = null) => {
  let whereClause = 'WHERE gm.status = 1';
  const params = [];
  let paramIndex = 1;

  if (dateFrom) {
    whereClause += ` AND gm.date_time_register >= $${paramIndex++}`;
    params.push(dateFrom);
  }
  if (dateTo) {
    whereClause += ` AND gm.date_time_register <= $${paramIndex++}`;
    params.push(dateTo);
  }

  const query = `
    SELECT
      bonus_type,
      COUNT(*) AS count,
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS total_earned,
      SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END) AS total_used
    FROM ganagas_movements gm
    ${whereClause}
    GROUP BY bonus_type
  `;
  const result = await pool.query(query, params);

  // Obtener totales generales
  const totalsQuery = `
    SELECT
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS total_earned,
      SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END) AS total_used,
      COUNT(DISTINCT customer_id) AS customers_with_movements
    FROM ganagas_movements gm
    ${whereClause}
  `;
  const totalsResult = await pool.query(totalsQuery, params);

  return {
    byType: result.rows,
    totals: totalsResult.rows[0]
  };
};

module.exports = {
  getConfigValue,
  getProductPoints,
  calculateBonusByPrice,
  registerMovement,
  processOrderBonuses,
  validateBalanceUsage,
  useBalance,
  grantBirthdayBonus,
  getStatistics
};
