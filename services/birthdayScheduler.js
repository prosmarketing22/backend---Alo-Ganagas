/**
 * Scheduler automatico de bonos de cumpleanos
 * Se ejecuta al iniciar el servidor y revisa periodicamente
 * si hay clientes cumpleaneros que no han recibido su bono
 */

const pool = require('../config/db');
const compensacionService = require('./compensacionService');

const INTERVAL_MS = 60 * 60 * 1000; // Revisar cada hora

/**
 * Obtiene la fecha actual en zona horaria de Peru
 */
const getPeruDate = () => {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Lima' }));
};

/**
 * Procesa bonos de cumpleanos para todos los clientes que cumplen hoy
 * y que aun no han recibido su bono este ano
 */
const processBirthdayBonuses = async () => {
  const now = getPeruDate();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();

  try {
    // Buscar clientes con cumpleanos hoy que NO han recibido bono este ano
    const query = `
      SELECT c.id, u.full_name
      FROM customers c
      JOIN users u ON c.user_id = u.id
      WHERE c.status = 'active'
        AND EXTRACT(MONTH FROM u.birth_date) = $1
        AND EXTRACT(DAY FROM u.birth_date) = $2
        AND NOT EXISTS (
          SELECT 1 FROM ganagas_movements gm
          WHERE gm.customer_id = c.id
            AND gm.description ILIKE '%cumpleaños%'
            AND EXTRACT(YEAR FROM gm.date_time_register) = $3
            AND gm.status = 1
        )
    `;
    const result = await pool.query(query, [currentMonth, currentDay, currentYear]);

    if (result.rows.length === 0) {
      return;
    }

    console.log(`[BirthdayScheduler] ${result.rows.length} cliente(s) con cumpleanos hoy sin bono. Procesando...`);

    for (const customer of result.rows) {
      try {
        await compensacionService.grantBirthdayBonus(customer.id, null);
        console.log(`[BirthdayScheduler] Bono otorgado a ${customer.full_name} (ID: ${customer.id})`);
      } catch (err) {
        console.error(`[BirthdayScheduler] Error otorgando bono a ${customer.full_name} (ID: ${customer.id}):`, err.message);
      }
    }
  } catch (err) {
    console.error('[BirthdayScheduler] Error general:', err.message);
  }
};

/**
 * Inicia el scheduler de bonos de cumpleanos
 */
const start = () => {
  console.log('[BirthdayScheduler] Iniciado - Revision cada hora');

  // Ejecutar inmediatamente al iniciar (con delay de 10s para que la DB este lista)
  setTimeout(() => {
    processBirthdayBonuses();
  }, 10000);

  // Repetir cada hora
  setInterval(processBirthdayBonuses, INTERVAL_MS);
};

module.exports = { start, processBirthdayBonuses };
