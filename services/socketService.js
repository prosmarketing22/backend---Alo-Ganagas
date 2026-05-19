/**
 * Socket Service - Servicio de WebSocket para notificaciones en tiempo real
 * Maneja la comunicacion bidireccional entre servidor y clientes
 */

let io = null;
const userSockets = new Map(); // Map userId -> Set of socket IDs

/**
 * Inicializar Socket.IO con el servidor HTTP
 * @param {Object} httpServer - Servidor HTTP de Express
 * @param {Object} corsOptions - Opciones CORS
 */
const initialize = (httpServer, corsOptions) => {
  const { Server } = require('socket.io');

  io = new Server(httpServer, {
    cors: corsOptions,
    transports: ['websocket', 'polling']
  });

  io.on('connection', (socket) => {
    console.log(`[Socket] Cliente conectado: ${socket.id}`);

    // Autenticar y registrar usuario
    socket.on('authenticate', (userId) => {
      if (!userId) return;

      socket.userId = userId;

      // Agregar socket al mapa de usuarios
      if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
      }
      userSockets.get(userId).add(socket.id);

      // Unir al room del usuario
      socket.join(`user_${userId}`);

      console.log(`[Socket] Usuario ${userId} autenticado en socket ${socket.id}`);
    });

    // Desconexion
    socket.on('disconnect', () => {
      console.log(`[Socket] Cliente desconectado: ${socket.id}`);

      if (socket.userId) {
        const userSocketSet = userSockets.get(socket.userId);
        if (userSocketSet) {
          userSocketSet.delete(socket.id);
          if (userSocketSet.size === 0) {
            userSockets.delete(socket.userId);
          }
        }
      }
    });
  });

  console.log('[Socket] Socket.IO inicializado correctamente');
  return io;
};

/**
 * Obtener instancia de Socket.IO
 */
const getIO = () => {
  if (!io) {
    console.warn('[Socket] Socket.IO no ha sido inicializado');
    return null;
  }
  return io;
};

/**
 * Emitir notificacion a un usuario especifico
 * @param {number} userId - ID del usuario destino
 * @param {string} event - Nombre del evento
 * @param {Object} data - Datos a enviar
 */
const emitToUser = (userId, event, data) => {
  if (!io) {
    console.warn('[Socket] No se puede emitir: Socket.IO no inicializado');
    return false;
  }

  io.to(`user_${userId}`).emit(event, data);
  console.log(`[Socket] Evento '${event}' emitido a usuario ${userId}`);
  return true;
};

/**
 * Emitir notificacion de llegada de pedido
 * @param {Object} notification - Datos de la notificacion
 * @param {number} userId - ID del usuario cliente
 */
const emitArrivalNotification = (notification, userId) => {
  return emitToUser(userId, 'arrival_notification', {
    type: 'ARRIVAL',
    notification: {
      id: notification.id,
      title: notification.title,
      message: notification.message,
      notification_type: notification.notification_type,
      reference_id: notification.reference_id,
      is_urgent: true,
      created_at: new Date().toISOString()
    },
    sound: true,
    vibrate: true
  });
};

/**
 * Emitir notificacion general
 * @param {Object} notification - Datos de la notificacion
 * @param {number} userId - ID del usuario destino
 */
const emitNotification = (notification, userId) => {
  return emitToUser(userId, 'new_notification', {
    notification: {
      id: notification.id,
      title: notification.title,
      message: notification.message,
      notification_type: notification.notification_type || notification.type,
      reference_id: notification.reference_id,
      is_read: false,
      created_at: new Date().toISOString()
    }
  });
};

/**
 * Emitir actualizacion del contador de notificaciones no leidas
 * @param {number} userId - ID del usuario
 * @param {number} count - Nuevo contador
 */
const emitUnreadCountUpdate = (userId, count) => {
  return emitToUser(userId, 'unread_count_update', { count });
};

/**
 * Emitir evento a multiples usuarios por sus IDs
 * @param {number[]} userIds - Array de IDs de usuario destino
 * @param {string} event - Nombre del evento
 * @param {Object} data - Datos a enviar
 */
const emitToUsers = (userIds, event, data) => {
  if (!io || !userIds || userIds.length === 0) return;

  for (const userId of userIds) {
    io.to(`user_${userId}`).emit(event, data);
  }
  console.log(`[Socket] Evento '${event}' emitido a ${userIds.length} usuarios`);
};

/**
 * Verificar si un usuario esta conectado
 * @param {number} userId - ID del usuario
 */
const isUserOnline = (userId) => {
  return userSockets.has(userId) && userSockets.get(userId).size > 0;
};

/**
 * Obtener numero de usuarios conectados
 */
const getConnectedUsersCount = () => {
  return userSockets.size;
};

module.exports = {
  initialize,
  getIO,
  emitToUser,
  emitToUsers,
  emitArrivalNotification,
  emitNotification,
  emitUnreadCountUpdate,
  isUserOnline,
  getConnectedUsersCount
};
