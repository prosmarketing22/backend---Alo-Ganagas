/**
 * Estado de cobro del crédito de cada pedido (fragmentos SQL compartidos).
 *
 * Los abonos se registran por cliente, no por pedido, así que la deuda actual
 * del cliente (customers.pending_debt) se atribuye a sus cargos más recientes:
 * lo que falta cobrar de un pedido es la parte de su cargo que no cubren los
 * cargos posteriores (equivale a aplicar los abonos en orden FIFO). Si el
 * cliente ya no debe nada, todos sus pedidos a crédito figuran como pagados.
 * Requiere los alias `o` (orders) y `c` (customers) en la consulta.
 */
const CREDIT_STATUS_JOIN = `
  LEFT JOIN LATERAL (
    SELECT
      SUM(cargo.amount) AS credit_amount,
      SUM(LEAST(cargo.amount, GREATEST(COALESCE(c.pending_debt, 0) - cargo.newer_charges, 0))) AS credit_pending
    FROM (
      SELECT
        t.amount,
        COALESCE((
          SELECT SUM(t2.amount)
          FROM customer_credit_transactions t2
          WHERE t2.customer_id = t.customer_id
            AND t2.transaction_type = 'CARGO'
            AND t2.status = 'active'
            AND t2.id > t.id
        ), 0) AS newer_charges
      FROM customer_credit_transactions t
      WHERE t.order_id = o.id
        AND t.transaction_type = 'CARGO'
        AND t.status = 'active'
    ) cargo
  ) cr ON true
`;

const CREDIT_STATUS_COLUMNS = `
  cr.credit_amount,
  cr.credit_pending,
  CASE
    WHEN cr.credit_amount IS NULL THEN NULL
    WHEN cr.credit_pending <= 0 THEN 'PAGADO'
    WHEN cr.credit_pending < cr.credit_amount THEN 'PARCIAL'
    ELSE 'PENDIENTE'
  END AS credit_status
`;

module.exports = { CREDIT_STATUS_JOIN, CREDIT_STATUS_COLUMNS };
