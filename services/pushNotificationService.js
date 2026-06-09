// ============================================================
// Push Notification Service - envío de FCM a usuarios CLIENTE/REPARTIDOR
// Fire-and-forget: nunca lanza, solo loguea para no romper el flujo principal.
// Incluye retry con backoff exponencial y registro de fallos en BD.
// ============================================================
const userPushTokenModel = require('../models/userPushTokenModel');
const { getMessaging, isInvalidTokenError } = require('./firebaseAdmin');
const pool = require('../config/db');

// Configuración de retry
const RETRY_CONFIG = {
  maxAttempts: 3,
  baseDelayMs: 1000, // 1s, 2s, 4s
  maxDelayMs: 8000
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Registrar un fallo de notificación en BD para reintento posterior.
 * Silencioso: si la tabla no existe, no rompe nada.
 */
const logFailure = async (userId, payload, errorMessage) => {
  try {
    await pool.query(
      `INSERT INTO notification_failures
        (user_id, payload, error_message, retry_count, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'pending', NOW(), NOW())`,
      [userId, JSON.stringify(payload), String(errorMessage || 'unknown').slice(0, 500), 0]
    );
  } catch (err) {
    // Si la tabla no existe (instalación antigua), solo log y seguimos
    console.warn('[push] No se pudo registrar fallo en BD:', err.message);
  }
};

/**
 * Construir el mensaje FCM a partir del payload.
 * Aislado para reutilizar en el worker de reintentos.
 */
const buildFcmMessage = ({ tokens, title, body, payloadData }) => ({
  tokens: tokens.map((t) => (typeof t === 'string' ? t : t.token)),
  notification: { title, body },
  data: payloadData,
  android: {
    priority: 'high',
    ttl: 60 * 60 * 1000, // 1 hora de vigencia para FCM
    notification: {
      channelId: 'aloganagas_default',
      sound: 'default',
      defaultSound: true,
      defaultVibrateTimings: true,
      priority: 'high',
      visibility: 'public'
    }
  },
  apns: {
    headers: {
      'apns-priority': '10'
    },
    payload: {
      aps: {
        sound: 'default',
        contentAvailable: true
      }
    }
  }
});

/**
 * Construir payload data (todos los valores deben ser strings para FCM).
 */
const buildPayloadData = ({ data = {}, notification_type, reference_type, reference_id, targetPath, notification_id }) => {
  const payloadData = {
    ...Object.fromEntries(
      Object.entries({
        notification_id: notification_id != null ? String(notification_id) : '',
        notification_type: notification_type || '',
        reference_type: reference_type || '',
        reference_id: reference_id != null ? String(reference_id) : '',
        target_path: targetPath || '',
        ...data
      }).filter(([, v]) => v !== undefined && v !== null)
    )
  };
  Object.keys(payloadData).forEach((k) => {
    payloadData[k] = String(payloadData[k]);
  });
  return payloadData;
};

/**
 * Enviar push a un usuario con reintentos.
 * Mantiene firma compatible: nunca lanza, solo loguea.
 */
const sendPushToUser = async (userId, payload) => {
  const {
    title,
    body,
    data = {},
    notification_type,
    reference_type,
    reference_id,
    notification_id
  } = payload || {};

  try {
    const messaging = getMessaging();
    if (!messaging) return;

    const tokens = await userPushTokenModel.getByUserId(userId);
    if (tokens.length === 0) return;

    const roleCode = await getUserRoleCode(userId);
    // Solo enviamos push a roles móviles
    if (roleCode !== 'CLIENTE' && roleCode !== 'REPARTIDOR') return;

    const targetPath = buildTargetPath(roleCode, { reference_type, reference_id, notification_type });
    const payloadData = buildPayloadData({
      data,
      notification_type,
      reference_type,
      reference_id,
      targetPath,
      notification_id
    });

    const message = buildFcmMessage({ tokens, title, body, payloadData });

    let lastError = null;
    let response = null;

    for (let attempt = 1; attempt <= RETRY_CONFIG.maxAttempts; attempt++) {
      try {
        response = await messaging.sendEachForMulticast(message);

        // Limpiar tokens inválidos en cada respuesta
        const invalidTokens = [];
        const transientFailureTokens = [];
        response.responses.forEach((res, idx) => {
          if (!res.success) {
            if (isInvalidTokenError(res.error)) {
              invalidTokens.push(tokens[idx].token);
            } else {
              transientFailureTokens.push(tokens[idx].token);
            }
          }
        });

        if (invalidTokens.length > 0) {
          await userPushTokenModel.removeMany(invalidTokens).catch((err) => {
            console.warn('[push] No se pudo limpiar tokens inválidos:', err.message);
          });
          console.log(`[push] ${invalidTokens.length} tokens inválidos removidos`);
        }

        console.log(`[push] user=${userId} attempt=${attempt} ok=${response.successCount} fail=${response.failureCount}`);

        // Si todos succeed, o si los que fallaron son inválidos (sin esperanza), terminamos
        if (response.failureCount === 0 || transientFailureTokens.length === 0) {
          return;
        }

        // Si hay fallos transitorios, reintentamos SOLO con esos tokens
        if (attempt < RETRY_CONFIG.maxAttempts) {
          const delayMs = Math.min(
            RETRY_CONFIG.baseDelayMs * Math.pow(2, attempt - 1),
            RETRY_CONFIG.maxDelayMs
          );
          console.log(`[push] user=${userId} reintentando en ${delayMs}ms (${transientFailureTokens.length} tokens)`);
          await sleep(delayMs);
          message.tokens = transientFailureTokens;
        } else {
          lastError = new Error(`Fallaron ${transientFailureTokens.length} tokens tras ${RETRY_CONFIG.maxAttempts} intentos`);
        }
      } catch (err) {
        lastError = err;
        console.error(`[push] user=${userId} attempt=${attempt} error:`, err.message);

        if (attempt < RETRY_CONFIG.maxAttempts) {
          const delayMs = Math.min(
            RETRY_CONFIG.baseDelayMs * Math.pow(2, attempt - 1),
            RETRY_CONFIG.maxDelayMs
          );
          await sleep(delayMs);
        }
      }
    }

    // Si llegamos aquí con error final, registrar fallo para reintento posterior
    if (lastError) {
      await logFailure(userId, payload, lastError.message);
    }
  } catch (err) {
    console.error('[push] sendPushToUser error:', err.message);
    // Registrar fallo crítico
    await logFailure(userId, payload, err.message);
  }
};

/**
 * Reintentar un registro de notification_failures.
 * Usado por notificationRetryWorker.
 * Retorna true si se envió OK, false si debe reintentar luego.
 */
const retryFailure = async (failureRow) => {
  try {
    const payload = typeof failureRow.payload === 'string'
      ? JSON.parse(failureRow.payload)
      : failureRow.payload;

    const messaging = getMessaging();
    if (!messaging) return false;

    const tokens = await userPushTokenModel.getByUserId(failureRow.user_id);
    if (tokens.length === 0) return true; // No hay tokens → no reintentamos más

    const roleCode = await getUserRoleCode(failureRow.user_id);
    if (roleCode !== 'CLIENTE' && roleCode !== 'REPARTIDOR') return true;

    const targetPath = buildTargetPath(roleCode, {
      reference_type: payload.reference_type,
      reference_id: payload.reference_id,
      notification_type: payload.notification_type
    });

    const payloadData = buildPayloadData({
      data: payload.data || {},
      notification_type: payload.notification_type,
      reference_type: payload.reference_type,
      reference_id: payload.reference_id,
      targetPath,
      notification_id: payload.notification_id
    });

    const message = buildFcmMessage({
      tokens,
      title: payload.title,
      body: payload.body,
      payloadData
    });

    const response = await messaging.sendEachForMulticast(message);

    // Limpiar tokens inválidos
    const invalidTokens = [];
    response.responses.forEach((res, idx) => {
      if (!res.success && isInvalidTokenError(res.error)) {
        invalidTokens.push(tokens[idx].token);
      }
    });
    if (invalidTokens.length > 0) {
      await userPushTokenModel.removeMany(invalidTokens).catch(() => {});
    }

    return response.successCount > 0 || response.failureCount === invalidTokens.length;
  } catch (err) {
    console.error('[push] retryFailure error:', err.message);
    return false;
  }
};

module.exports = {
  sendPushToUser,
  retryFailure,
  logFailure
};
