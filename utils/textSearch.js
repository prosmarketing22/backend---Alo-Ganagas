/**
 * Búsqueda universal (sin tildes y sin distinguir mayúsculas).
 *
 * "maria" encuentra "María", "nunez" encuentra "Núñez" y viceversa: el texto
 * buscado y la columna se normalizan igual (minúsculas, sin tildes ni diéresis, ñ → n).
 * No depende de la extensión unaccent de PostgreSQL.
 */

/** Expresión SQL normalizada: minúsculas y sin tildes */
const normalizeSql = (expr) =>
  `translate(lower(COALESCE(${expr}, '')), 'áéíóúüñàèìòùÁÉÍÓÚÜÑ', 'aeiouunaeiouaeiouun')`;

/** Mismo criterio que normalizeSql, aplicado al texto que escribe el usuario */
const normalizeText = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/**
 * Palabras a buscar: normalizadas, sin comodines de LIKE y con un tope
 * (cada palabra debe aparecer en algún campo, en cualquier orden).
 */
const searchTerms = (value, max = 6) =>
  normalizeText(value)
    .replace(/[%_\\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, max);

module.exports = { normalizeSql, normalizeText, searchTerms };
