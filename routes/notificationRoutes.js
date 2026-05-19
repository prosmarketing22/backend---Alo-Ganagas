const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const authMiddleware = require('../middleware/authMiddleware');

// Todas las rutas requieren autenticacion
router.use(authMiddleware);

// Rutas de notificaciones
router.get('/', notificationController.getMyNotifications);
router.get('/unread-count', notificationController.getUnreadCount);
router.put('/:id/read', notificationController.markAsRead);
router.put('/read-all', notificationController.markAllAsRead);

// Push tokens FCM (deben ir antes de '/:id' para no chocar con esa ruta)
router.post('/push-token', notificationController.registerPushToken);
router.delete('/push-token/:token', notificationController.unregisterPushToken);

router.delete('/:id', notificationController.deleteNotification);

module.exports = router;
