/**
 * Búsqueda universal (sin tildes y sin distinguir mayúsculas).
 *
 * "maria" encuentra "María", "nunez" encuentra "Núñez" y viceversa: el texto
 * buscado y la columna se normalizan igual (minúsculas, sin tildes ni diéresis, ñ → n).
 * Cada palabra puede estar en cualquier campo y en cualquier orden ("esquivel maria").
 * No depende de la extensión unaccent de PostgreSQL.
 *
 * Es la configuración del módulo Clientes: TODO buscador de clientes debe usarla.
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

/** Patrones LIKE de la búsqueda ('%palabra%'), para `haystack LIKE ALL ($n::text[])` */
const searchPatterns = (value, max) => searchTerms(value, max).map((term) => `%${term}%`);

/** Solo los dígitos de una columna (teléfono "987 654 321" = "987654321") */
const digitsSql = (expr) => `regexp_replace(COALESCE(${expr}, ''), '\\D', '', 'g')`;

/** Texto normalizado donde se busca: varias columnas unidas */
const searchHaystackSql = (...columns) => normalizeSql(`concat_ws(' ', ${columns.flat().join(', ')})`);

/**
 * Datos del cliente donde busca el módulo Clientes (teléfono también solo con dígitos).
 * @param {string} u  alias de la tabla users del cliente
 * @param {string} c  alias de la tabla customers
 */
const customerSearchColumns = (u = 'u', c = 'c') => [
  `${u}.full_name`,
  `${u}.email`,
  `${c}.dni`,
  `${u}.phone`,
  digitsSql(`${u}.phone`),
  `${c}.address`,
  `${c}.district`,
  `${c}.referral_code`
];

/**
 * Condiciones SQL de la búsqueda universal: una por palabra (todas deben cumplirse).
 * @param {string} search    texto que escribió el usuario
 * @param {(value: string) => string} addParam  agrega el valor a los parámetros y devuelve su placeholder ($n)
 * @param {string|((placeholder: string) => string)} haystack  expresión normalizada
 *        (searchHaystackSql), o función que arma la condición de una palabra
 * @returns {string[]}
 */
const searchConditions = (search, addParam, haystack) =>
  searchTerms(search).map((term) => {
    const placeholder = addParam(`%${term}%`);
    return typeof haystack === 'function' ? haystack(placeholder) : `${haystack} LIKE ${placeholder}`;
  });

module.exports = {
  normalizeSql,
  normalizeText,
  searchTerms,
  searchPatterns,
  digitsSql,
  searchHaystackSql,
  customerSearchColumns,
  searchConditions
};
