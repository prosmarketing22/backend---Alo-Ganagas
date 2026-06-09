const pool = require('../config/db');
const pushNotificationService = require('../services/pushNotificationService');

/**
 * Obtener notificaciones de un usuario con filtros
 */
const getByUserId = async (userId, filters = {}) => {
  const {
    page = 1,
    limit = 20,
    notification_type,
    is_read,
    date_from,
    date_to
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE n.user_id = $1 AND n.status = 'active'`;
  const params = [userId];
  let paramIndex = 2;

  if (notification_type) {
    whereClause += ` AND n.notification_type = $${paramIndex++}`;
    params.push(notification_type);
  }

  if (is_read !== undefined) {
    whereClause += ` AND n.is_read = $${paramIndex++}`;
    params.push(is_read === 'true' || is_read === true);
  }

  if (date_from) {
    whereClause += ` AND n.date_time_registration >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND n.date_time_registration <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Count query
  const countQuery = `
    SELECT COUNT(*) FROM notifications n
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  // Main query - aliases 'type' y 'created_at' para compatibilidad con frontend
  const query = `
    SELECT
      n.id,
      n.user_id,
      n.title,
      n.message,
      n.notification_type AS type,
      n.is_read,
      n.reference_id,
      n.reference_type,
      n.status,
      n.date_time_registration AS created_at
    FROM notifications n
    ${whereClause}
    ORDER BY n.date_time_registration DESC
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
 * Obtener contador de notificaciones no leidas
 */
const getUnreadCount = async (userId) => {
  const query = `
    SELECT COUNT(*) AS unread_count
    FROM notifications
    WHERE user_id = $1
      AND is_read = false
      AND status = 'active'
  `;
  const result = await pool.query(query, [userId]);
  return parseInt(result.rows[0].unread_count);
};

/**
 * Marcar notificacion como leida
 */
const markAsRead = async (id, userId) => {
  const query = `
    UPDATE notifications
    SET is_read = true
    WHERE id = $1 AND user_id = $2
    RETURNING *
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

/**
 * Marcar todas las notificaciones como leidas
 */
const markAllAsRead = async (userId) => {
  const query = `
    UPDATE notifications
    SET is_read = true
    WHERE user_id = $1 AND is_read = false
    RETURNING id
  `;
  const result = await pool.query(query, [userId]);
  return result.rowCount;
};

/**
 * Crear notificacion
 */
const create = async (data) => {
  const {
    user_id,
    title,
    message,
    notification_type,
    reference_id,
    reference_type
  } = data;

  const query = `
    INSERT INTO notifications (
      user_id,
      title,
      message,
      notification_type,
      reference_id,
      reference_type,
      is_read,
      status
    ) VALUES ($1, $2, $3, $4, $5, $6, false, 'active')
    RETURNING *
  `;

  const result = await pool.query(query, [
    user_id,
    title,
    message,
    notification_type,
    reference_id || null,
    reference_type || null
  ]);

  const created = result.rows[0];

  // Fire-and-forget: enviar push FCM si el usuario es CLIENTE o REPARTIDOR
  // El servicio internamente reintenta y registra fallos en BD si todo falla.
  if (created) {
    pushNotificationService
      .sendPushToUser(user_id, {
        title,
        body: message,
        notification_type,
        reference_type: reference_type || null,
        reference_id: reference_id || null,
        notification_id: created.id
      })
      .catch((err) => console.error('[push] error fire-and-forget:', err.message));
  }

  return created;
};

/**
 * Eliminar notificacion (soft delete)
 */
const remove = async (id, userId) => {
  const query = `
    UPDATE notifications
    SET status = 'inactive'
    WHERE id = $1 AND user_id = $2
    RETURNING *
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

module.exports = {
  getByUserId,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  create,
  remove
};
