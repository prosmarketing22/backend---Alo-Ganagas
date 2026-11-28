/**
 * PAGO MIXTO (varios métodos en un mismo pago) — reglas compartidas.
 *
 * Las usan el cobro y devolución unificados (models/collectionOperationModel.js) y el registro de
 * compras a proveedores (models/purchaseModel.js). El frontend aplica las mismas reglas en
 * src/utils/mixedPayment.js.
 *
 * Un detalle válido tiene al menos dos métodos con monto, sin repetir, todos permitidos, y su suma
 * coincide con el monto del pago.
 */

const MIXED_METHOD = 'MIXTO';
const MIN_MIXED_METHODS = 2;
const MONEY_TOLERANCE = 0.009;

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const defaultError = (message) => {
  const error = new Error(message);
  error.status = 400;
  return error;
};

/**
 * Normaliza y valida el detalle de un pago mixto.
 *
 * @param {Array|string} raw  [{ method, amount, ...extra }] (también acepta el JSON en texto)
 * @param {Object} options
 * @param {string[]} options.allowedMethods  Métodos permitidos (sin MIXTO)
 * @param {number}   [options.expectedTotal] Monto que debe sumar el detalle
 * @param {string}   [options.totalLabel]    Cómo se nombra ese monto en el mensaje de error
 * @param {string[]} [options.extraFields]   Campos de texto adicionales que se conservan (p. ej. operation_number)
 * @param {Function} [options.makeError]     (message) => Error, para usar el error propio de cada módulo
 * @returns {Array<{ method: string, amount: number }>} Solo las partes con monto > 0
 */
const parseMixedPaymentDetails = (raw, {
  allowedMethods = [],
  expectedTotal,
  totalLabel = 'el monto a cobrar',
  extraFields = [],
  makeError = defaultError
} = {}) => {
  let details = raw;
  if (typeof details === 'string') {
    try { details = JSON.parse(details); } catch { details = null; }
  }
  if (!Array.isArray(details)) throw makeError('Indica el detalle del pago mixto');

  const clean = details
    .map((d) => {
      const part = { method: String(d?.method || '').toUpperCase(), amount: round2(Number(d?.amount)) };
      extraFields.forEach((field) => {
        const value = d?.[field];
        part[field] = value === undefined || value === null ? null : String(value).trim() || null;
      });
      return part;
    })
    .filter((d) => d.amount > 0);

  if (clean.length < MIN_MIXED_METHODS) throw makeError('El pago mixto necesita al menos dos métodos con monto');

  const seen = new Set();
  for (const d of clean) {
    if (d.method === MIXED_METHOD || !allowedMethods.includes(d.method)) {
      throw makeError(`Método de pago no válido en el pago mixto: ${d.method}`);
    }
    if (seen.has(d.method)) throw makeError('No repitas el mismo método en el pago mixto');
    seen.add(d.method);
  }

  if (expectedTotal !== undefined && expectedTotal !== null) {
    const sum = round2(clean.reduce((s, d) => s + d.amount, 0));
    const expected = round2(expectedTotal);
    if (Math.abs(sum - expected) > MONEY_TOLERANCE) {
      throw makeError(`El detalle del pago mixto (S/ ${sum.toFixed(2)}) no coincide con ${totalLabel} (S/ ${expected.toFixed(2)})`);
    }
  }

  return clean;
};

module.exports = {
  MIXED_METHOD,
  MIN_MIXED_METHODS,
  parseMixedPaymentDetails
};
