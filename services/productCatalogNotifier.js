/**
 * Aviso en vivo de cambios del catálogo de productos.
 * Gerencia administra el catálogo y Base / Recepción lo consulta: cuando Gerencia
 * registra, edita, activa/desactiva o elimina un producto, ambos refrescan al instante.
 * Nunca lanza: un fallo al avisar no debe afectar la operación.
 */
const pool = require('../config/db');
const socketService = require('./socketService');

const EVENT = 'products_catalog_changed';

const getStaffIds = async () => {
  const { rows } = await pool.query(`
    SELECT u.id FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE r.code IN ('GERENTE', 'BASE') AND u.status = 'active'
  `);
  return rows.map((r) => r.id);
};

const notifyCatalogChanged = async ({ action, productId = null, userId = null }) => {
  try {
    const ids = await getStaffIds();
    if (ids.length === 0) return;
    socketService.emitToUsers(ids, EVENT, {
      action,
      product_id: productId ? Number(productId) : null,
      by_user_id: userId,
      at: new Date().toISOString()
    });
  } catch (error) {
    console.error('No se pudo avisar el cambio del catálogo de productos:', error.message);
  }
};

/**
 * Middleware: avisa a Gerencia y Base cuando la respuesta termina con éxito (2xx).
 * Se registra antes del controlador, así no hace falta tocar cada controlador.
 * @param {'created'|'updated'|'status'|'deleted'} action
 */
const notifyOnSuccess = (action) => (req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      notifyCatalogChanged({ action, productId: req.params?.id, userId: req.user?.id || null });
    }
  });
  next();
};

module.exports = {
  EVENT,
  notifyCatalogChanged,
  notifyOnSuccess
};
