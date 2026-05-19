const notificationModel = require('../models/notificationModel');
const userPushTokenModel = require('../models/userPushTokenModel');

/**
 * Obtener notificaciones del usuario autenticado
 */
const getMyNotifications = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      notification_type: req.query.notification_type,
      is_read: req.query.is_read,
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const result = await notificationModel.getByUserId(userId, filters);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getMyNotifications:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener contador de notificaciones no leidas
 */
const getUnreadCount = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const count = await notificationModel.getUnreadCount(userId);
    // Devuelve 'count' para compatibilidad con frontend hook useNotificationApi
    res.json({ success: true, data: { count } });
  } catch (error) {
    console.error('Error en getUnreadCount:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Marcar notificacion como leida
 */
const markAsRead = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const notification = await notificationModel.markAsRead(id, userId);

    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notificación no encontrada' });
    }

    res.json({ success: true, data: notification, message: 'Notificación marcada como leída' });
  } catch (error) {
    console.error('Error en markAsRead:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Marcar todas las notificaciones como leidas
 */
const markAllAsRead = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const count = await notificationModel.markAllAsRead(userId);
    res.json({
      success: true,
      data: { updated_count: count },
      message: `${count} notificaciones marcadas como leídas`
    });
  } catch (error) {
    console.error('Error en markAllAsRead:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar notificacion
 */
const deleteNotification = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const notification = await notificationModel.remove(id, userId);

    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notificación no encontrada' });
    }

    res.json({ success: true, message: 'Notificación eliminada exitosamente' });
  } catch (error) {
    console.error('Error en deleteNotification:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar/actualizar token FCM del dispositivo del usuario
 */
const registerPushToken = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }
    const { token, platform } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ success: false, message: 'Token requerido' });
    }
    const record = await userPushTokenModel.upsert({
      user_id: userId,
      token,
      platform: platform || 'android'
    });
    res.json({ success: true, data: { id: record.id } });
  } catch (error) {
    console.error('Error en registerPushToken:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar token FCM (logout o token rotado)
 */
const unregisterPushToken = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }
    const { token } = req.params;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Token requerido' });
    }
    await userPushTokenModel.removeByUser(userId, token);
    res.json({ success: true });
  } catch (error) {
    console.error('Error en unregisterPushToken:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getMyNotifications,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  deleteNotification,
  registerPushToken,
  unregisterPushToken
};
