const pool = require('../config/db');

/**
 * Obtener historial de movimientos de un cliente
 */
const getCustomerHistory = async (customerId, filters = {}) => {
  const { page = 1, limit = 20, bonus_type, date_from, date_to } = filters;
  const offset = (page - 1) * limit;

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
  const query = `
    SELECT
      gm.id,
      gm.customer_id,
      gm.bonus_type,
      gm.amount,
      gm.previous_balance,
      gm.new_balance,
      gm.order_id,
      gm.related_customer_id,
      gm.description,
      gm.date_time_register,
      o.order_number,
      rc.referral_code AS related_customer_code,
      ru.full_name AS related_customer_name
    FROM ganagas_movements gm
    LEFT JOIN orders o ON gm.order_id = o.id
    LEFT JOIN customers rc ON gm.related_customer_id = rc.id
    LEFT JOIN users ru ON rc.user_id = ru.id
    ${whereClause}
    ORDER BY gm.date_time_register DESC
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
 * Obtener saldo actual de un cliente
 */
const getCustomerBalance = async (customerId) => {
  const query = `
    SELECT
      c.id,
      c.ganagas_balance,
      c.pending_debt,
      c.active_referrals_count,
      c.ten_referrals_bonus_claimed,
      u.full_name,
      u.birth_date
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.id = $1
  `;
  const result = await pool.query(query, [customerId]);

  if (result.rows.length === 0) {
    return null;
  }

  const customer = result.rows[0];

  // Obtener minimo para usar saldo
  const configQuery = `SELECT value FROM configurations WHERE key = 'MINIMO_USO_SALDO' AND status = 'active'`;
  const configResult = await pool.query(configQuery);
  const minBalance = parseFloat(configResult.rows[0]?.value || '5');

  // Calcular totales de bonos
  const statsQuery = `
    SELECT
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS total_earned,
      SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END) AS total_used,
      COUNT(*) AS total_movements
    FROM ganagas_movements
    WHERE customer_id = $1 AND status = 1
  `;
  const statsResult = await pool.query(statsQuery, [customerId]);
  const stats = statsResult.rows[0];

  return {
    ...customer,
    can_use_balance: parseFloat(customer.ganagas_balance) >= minBalance &&
                     parseFloat(customer.pending_debt) === 0,
    min_balance_to_use: minBalance,
    total_earned: parseFloat(stats.total_earned || 0),
    total_used: parseFloat(stats.total_used || 0),
    total_movements: parseInt(stats.total_movements || 0)
  };
};

/**
 * Obtener resumen general de GANAGAS
 */
const getSummary = async (dateFrom = null, dateTo = null) => {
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

  // Resumen por tipo de bono
  const byTypeQuery = `
    SELECT
      bonus_type,
      COUNT(*) AS count,
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS total_positive,
      SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END) AS total_negative
    FROM ganagas_movements gm
    ${whereClause}
    GROUP BY bonus_type
    ORDER BY total_positive DESC
  `;
  const byTypeResult = await pool.query(byTypeQuery, params);

  // Totales generales
  const totalsQuery = `
    SELECT
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS total_earned,
      SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END) AS total_used,
      COUNT(DISTINCT customer_id) AS active_customers
    FROM ganagas_movements gm
    ${whereClause}
  `;
  const totalsResult = await pool.query(totalsQuery, params);

  // Saldo total acumulado en clientes
  const balanceQuery = `
    SELECT SUM(ganagas_balance) AS total_balance
    FROM customers
    WHERE status = 'active'
  `;
  const balanceResult = await pool.query(balanceQuery);

  // Top 10 clientes con mas saldo
  const topQuery = `
    SELECT
      c.id,
      c.ganagas_balance,
      c.address,
      c.district,
      u.full_name,
      u.phone
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.status = 'active' AND c.ganagas_balance > 0
    ORDER BY c.ganagas_balance DESC
    LIMIT 10
  `;
  const topResult = await pool.query(topQuery);

  return {
    by_type: byTypeResult.rows,
    totals: {
      total_earned: parseFloat(totalsResult.rows[0]?.total_earned || 0),
      total_used: parseFloat(totalsResult.rows[0]?.total_used || 0),
      active_customers: parseInt(totalsResult.rows[0]?.active_customers || 0),
      total_balance_accumulated: parseFloat(balanceResult.rows[0]?.total_balance || 0)
    },
    top_customers: topResult.rows
  };
};

/**
 * Obtener movimientos recientes (para dashboard)
 */
const getRecentMovements = async (limit = 10) => {
  const query = `
    SELECT
      gm.id,
      gm.bonus_type,
      gm.amount,
      gm.new_balance,
      gm.description,
      gm.date_time_register,
      gm.order_id,
      o.order_number,
      u.full_name AS customer_name
    FROM ganagas_movements gm
    JOIN customers c ON gm.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    LEFT JOIN orders o ON gm.order_id = o.id
    WHERE gm.status = 1
    ORDER BY gm.date_time_register DESC
    LIMIT $1
  `;
  const result = await pool.query(query, [limit]);
  return result.rows;
};

/**
 * Obtener clientes con cumpleaños hoy
 * Incluye si ya recibio el bono de cumpleaños este año
 * Usa zona horaria de Perú (America/Lima) para consistencia local/producción
 */
const getCustomersWithBirthdayToday = async () => {
  // Obtener fecha actual en zona horaria de Perú
  const nowInPeru = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
  const currentYear = nowInPeru.getFullYear();
  const currentMonth = nowInPeru.getMonth() + 1; // getMonth() es 0-indexed
  const currentDay = nowInPeru.getDate();

  const query = `
    SELECT
      c.id,
      c.ganagas_balance,
      c.address,
      c.district,
      u.full_name,
      u.phone,
      u.birth_date,
      CASE WHEN EXISTS (
        SELECT 1 FROM ganagas_movements gm
        WHERE gm.customer_id = c.id
          AND gm.description ILIKE '%cumpleaños%'
          AND EXTRACT(YEAR FROM gm.date_time_register) = $1
          AND gm.status = 1
      ) THEN true ELSE false END AS birthday_bonus_granted
    FROM customers c
    JOIN users u ON c.user_id = u.id
    WHERE c.status = 'active'
      AND EXTRACT(MONTH FROM u.birth_date) = $2
      AND EXTRACT(DAY FROM u.birth_date) = $3
    ORDER BY u.full_name ASC
  `;
  const result = await pool.query(query, [currentYear, currentMonth, currentDay]);
  return result.rows;
};

/**
 * Verificar si cliente ya recibio bono de cumpleaños este año
 * Usa zona horaria de Perú (America/Lima) para consistencia
 */
const hasBirthdayBonusThisYear = async (customerId) => {
  const nowInPeru = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
  const currentYear = nowInPeru.getFullYear();
  const query = `
    SELECT id FROM ganagas_movements
    WHERE customer_id = $1
      AND description LIKE '%cumpleaños%'
      AND EXTRACT(YEAR FROM date_time_register) = $2
  `;
  const result = await pool.query(query, [customerId, currentYear]);
  return result.rows.length > 0;
};

module.exports = {
  getCustomerHistory,
  getCustomerBalance,
  getSummary,
  getRecentMovements,
  getCustomersWithBirthdayToday,
  hasBirthdayBonusThisYear
};
