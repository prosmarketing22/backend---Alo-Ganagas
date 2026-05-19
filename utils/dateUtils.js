/**
 * Utilidades para manejo de fechas y timezone
 *
 * REGLA: El sistema opera en timezone America/Lima (UTC-5)
 * - Las fechas recibidas del frontend son fechas locales de Lima
 * - Se convierten a UTC antes de comparar con la base de datos
 * - La base de datos almacena todo en UTC (TIMESTAMPTZ)
 */

// Offset de Lima: UTC-5 (Perú no tiene horario de verano)
const LIMA_UTC_OFFSET_HOURS = -5;

/**
 * Convierte una fecha string "YYYY-MM-DD" de Lima a inicio del día en UTC
 *
 * Ejemplo:
 * - Input: "2026-01-30" (30 de enero en Lima)
 * - Lima: 2026-01-30 00:00:00 (UTC-5)
 * - UTC:  2026-01-30 05:00:00
 *
 * @param {string} dateStr - Fecha en formato "YYYY-MM-DD"
 * @returns {string} - Fecha ISO en UTC
 */
const toStartOfDayUTC = (dateStr) => {
  if (!dateStr) return null;

  // Si ya tiene formato ISO completo con timezone, devolverlo tal cual
  if (dateStr.includes('T') && (dateStr.includes('Z') || dateStr.includes('+'))) {
    return dateStr;
  }

  // Extraer componentes de la fecha
  const [year, month, day] = dateStr.split('T')[0].split('-').map(Number);

  // Crear fecha como medianoche en Lima
  // Lima es UTC-5, así que medianoche en Lima = 05:00 UTC
  const utcDate = new Date(Date.UTC(year, month - 1, day, -LIMA_UTC_OFFSET_HOURS, 0, 0, 0));

  return utcDate.toISOString();
};

/**
 * Convierte una fecha string "YYYY-MM-DD" de Lima a fin del día en UTC
 *
 * Ejemplo:
 * - Input: "2026-01-30" (30 de enero en Lima)
 * - Lima: 2026-01-30 23:59:59.999 (UTC-5)
 * - UTC:  2026-01-31 04:59:59.999
 *
 * @param {string} dateStr - Fecha en formato "YYYY-MM-DD"
 * @returns {string} - Fecha ISO en UTC
 */
const toEndOfDayUTC = (dateStr) => {
  if (!dateStr) return null;

  // Si ya tiene formato ISO completo con timezone, devolverlo tal cual
  if (dateStr.includes('T') && (dateStr.includes('Z') || dateStr.includes('+'))) {
    return dateStr;
  }

  // Extraer componentes de la fecha
  const [year, month, day] = dateStr.split('T')[0].split('-').map(Number);

  // Crear fecha como fin del día en Lima (23:59:59.999)
  // Lima es UTC-5, así que 23:59:59.999 en Lima = 04:59:59.999 UTC del día siguiente
  const utcDate = new Date(Date.UTC(year, month - 1, day, 23 - LIMA_UTC_OFFSET_HOURS, 59, 59, 999));

  return utcDate.toISOString();
};

/**
 * Convierte una fecha UTC a fecha local de Lima para mostrar
 *
 * @param {Date|string} utcDate - Fecha en UTC
 * @returns {Date} - Fecha ajustada a Lima
 */
const toLocalLima = (utcDate) => {
  if (!utcDate) return null;

  const date = typeof utcDate === 'string' ? new Date(utcDate) : utcDate;

  // Ajustar por el offset de Lima
  return new Date(date.getTime() + (LIMA_UTC_OFFSET_HOURS * 60 * 60 * 1000));
};

/**
 * Formatea una fecha UTC como string en formato local de Lima
 *
 * @param {Date|string} utcDate - Fecha en UTC
 * @param {string} format - Formato deseado: 'date', 'datetime', 'time'
 * @returns {string} - Fecha formateada
 */
const formatToLima = (utcDate, format = 'datetime') => {
  if (!utcDate) return '';

  const limaDate = toLocalLima(utcDate);

  const pad = (n) => n.toString().padStart(2, '0');

  const year = limaDate.getUTCFullYear();
  const month = pad(limaDate.getUTCMonth() + 1);
  const day = pad(limaDate.getUTCDate());
  const hours = pad(limaDate.getUTCHours());
  const minutes = pad(limaDate.getUTCMinutes());
  const seconds = pad(limaDate.getUTCSeconds());

  switch (format) {
    case 'date':
      return `${year}-${month}-${day}`;
    case 'time':
      return `${hours}:${minutes}:${seconds}`;
    case 'datetime':
    default:
      return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }
};

module.exports = {
  LIMA_UTC_OFFSET_HOURS,
  toStartOfDayUTC,
  toEndOfDayUTC,
  toLocalLima,
  formatToLima
};
