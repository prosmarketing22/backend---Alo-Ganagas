// ============================================================
// Push Notification Service - envío de FCM a usuarios CLIENTE/REPARTIDOR
// Fire-and-forget: nunca lanza, solo loguea para no romper el flujo principal.
// ============================================================
const userPushTokenModel = require('../models/userPushTokenModel');
const { getMessaging, isInvalidTokenError } = require('./firebaseAdmin');
const pool = require('../config/db');

const getUserRoleCode = async (userId) => {
  const result = await pool.query(
    `SELECT r.code FROM users u JOIN roles r ON u.role_id = r.id WHERE u.id = $1`,
    [userId]
  );
  return result.rows[0]?.code || null;
};

const buildTargetPath = (roleCode, { reference_type, reference_id, notification_type }) => {
  if (roleCode === 'CLIENTE') {
    if (reference_type === 'order' && reference_id) return `/portal/orders/${reference_id}`;
    if (notification_type === 'GANAGAS') return '/portal/ganagas';
    if (notification_type === 'MANTENIMIENTO') return '/portal/notifications';
    if (notification_type === 'REFERIDO') return '/portal/referrals';
    return '/portal/notifications';
  }
  if (roleCode === 'REPARTIDOR') {
    if (reference_type === 'order') return '/repartidor/entregas';
    if (reference_type === 'maintenance_request') return '/repartidor/mantenimiento';
    return '/repartidor/notificaciones';
  }
  return null;
};

const sendPushToUser = async (userId, { title, body, data = {}, notification_type, reference_type, reference_id }) => {
  try {
    const messaging = getMessaging();
    if (!messaging) return;

    const tokens = await userPushTokenModel.getByUserId(userId);
    if (tokens.length === 0) return;

    const roleCode = await getUserRoleCode(userId);
    // Solo enviamos push a roles móviles
    if (roleCode !== 'CLIENTE' && roleCode !== 'REPARTIDOR') return;

    const targetPath = buildTargetPath(roleCode, { reference_type, reference_id, notification_type });

    const payloadData = {
      ...Object.fromEntries(
        Object.entries({
          notification_type: notification_type || '',
          reference_type: reference_type || '',
          reference_id: reference_id != null ? String(reference_id) : '',
          target_path: targetPath || '',
          ...data
        }).filter(([, v]) => v !== undefined && v !== null)
      )
    };

    // FCM exige que todos los valores en data sean strings
    Object.keys(payloadData).forEach((k) => {
      payloadData[k] = String(payloadData[k]);
    });

    const message = {
      tokens: tokens.map((t) => t.token),
      notification: { title, body },
      data: payloadData,
      android: {
        priority: 'high',
        notification: {
          channelId: 'aloganagas_default',
          sound: 'default'
        }
      }
    };

    const response = await messaging.sendEachForMulticast(message);

    // Limpiar tokens inválidos
    const invalidTokens = [];
    response.responses.forEach((res, idx) => {
      if (!res.success && isInvalidTokenError(res.error)) {
        invalidTokens.push(tokens[idx].token);
      }
    });
    if (invalidTokens.length > 0) {
      await userPushTokenModel.removeMany(invalidTokens);
      console.log(`[push] ${invalidTokens.length} tokens inválidos removidos`);
    }

    console.log(`[push] user=${userId} ok=${response.successCount} fail=${response.failureCount}`);
  } catch (err) {
    console.error('[push] sendPushToUser error:', err.message);
  }
};

module.exports = {
  sendPushToUser
};
