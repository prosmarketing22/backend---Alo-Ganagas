/**
 * Pago desde la App del cliente (fragmento SQL compartido).
 *
 * Devuelve, como JSON en la columna `app_payment`, el pago no anulado del pedido
 * (como máximo hay uno: índice único parcial en app_payments). NULL si el cliente
 * no inició un pago desde su App.
 *
 * Estados: PENDIENTE (eligió el método, aún no envía) · EN_VERIFICACION (envió
 * comprobante / N° de operación) · PAGADO (Gerencia verificó el ingreso real del
 * dinero) · OBSERVADO (Gerencia encontró un problema).
 *
 * @param {string} orderAlias alias de la tabla orders en la consulta
 */
const appPaymentColumn = (orderAlias = 'o') => `
  (
    SELECT json_build_object(
      'id', ap.id,
      'status', ap.status,
      'payment_method', ap.payment_method,
      'amount', ap.amount,
      'operation_number', COALESCE(ap.verified_operation_number, ap.operation_number),
      'voucher_path', ap.voucher_path,
      'submitted_at', ap.submitted_at,
      'verified_at', ap.verified_at,
      -- El motivo solo se expone cuando el pago está observado (lo debe corregir el cliente);
      -- las notas internas de la confirmación no salen de Gerencia.
      'review_note', CASE WHEN ap.status = 'OBSERVADO' THEN ap.review_note END,
      'applied_at', ap.applied_at
    )
    FROM app_payments ap
    WHERE ap.order_id = ${orderAlias}.id AND ap.status <> 'ANULADO'
    ORDER BY ap.id DESC
    LIMIT 1
  ) AS app_payment
`;

module.exports = { appPaymentColumn };
