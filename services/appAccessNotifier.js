/**
 * Aviso en vivo de cambios en el acceso a la App de un cliente.
 * Cuando alguien envía o confirma un acceso, o el cliente ingresa por primera vez
 * (cuenta activada), Gerencia y Base ven la columna "Estado de App" al día sin recargar.
 * Nunca lanza: un fallo al avisar no debe afectar la operación.
 */
const pool = require('../config/db');
const socketService = require('./socketService');
const appAccessModel = require('../models/appAccessModel');

const EVENT = 'customer_app_access_changed';

const getStaffIds = async () => {
  const { rows } = await pool.query(`
    SELECT u.id FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE r.code IN ('GERENTE', 'BASE') AND u.status = 'active'
  `);
  return rows.map((r) => r.id);
};

/**
 * @param {Object} params
 * @param {number} params.customerId
 * @param {'prepared'|'confirmed'|'activated'} params.reason
 * @param {Object} [params.access] estado ya calculado (si no, se consulta)
 * @param {number} [params.userId] quién hizo el cambio
 */
const notifyAccessChanged = async ({ customerId, reason, access = null, userId = null }) => {
  try {
    if (!customerId) return;
    const [ids, summary] = await Promise.all([
      getStaffIds(),
      access ? Promise.resolve(access) : appAccessModel.getAccessSummary(customerId)
    ]);
    if (ids.length === 0 || !summary) return;
    socketService.emitToUsers(ids, EVENT, {
      customer_id: Number(customerId),
      reason,
      access: summary,
      by_user_id: userId,
      at: new Date().toISOString()
    });
  } catch (error) {
    console.error('No se pudo avisar el cambio de acceso a la App:', error.message);
  }
};

module.exports = { EVENT, notifyAccessChanged };
