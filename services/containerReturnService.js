const emptyContainerStock = require('../models/emptyContainerStockModel');

/**
 * DEVOLUCIÓN DE ENVASES PRESTADOS A CLIENTES (balones de gas y bidones de agua)
 *
 * Única lógica para registrar que un cliente devuelve envases vacíos:
 * - Aplica la cantidad a sus préstamos NOS_DEBEN en orden FIFO (el más antiguo primero).
 * - Mismo criterio de estados que Gerencia (customerLoanModel): 1 = activo, 2 = devuelto en parte,
 *   3 = devuelto por completo. Pendiente = estados 1 y 2.
 * - Deja un registro en customer_loan_returns por cada préstamo tocado (trazabilidad).
 * - Suma los vacíos al stock del almacén que los recibe (empty_container_stock).
 * Debe ejecutarse dentro de una transacción (db = cliente con BEGIN).
 */

const CONTAINER_TYPES = ['BALON_GAS', 'BIDON_AGUA'];
const CONTAINER_LABELS = { BALON_GAS: 'balones de gas', BIDON_AGUA: 'bidones de agua' };

const httpError = (status, message) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

/** Envases que el cliente debe, por tipo. Con lock = true bloquea sus préstamos hasta el COMMIT. */
const getPendingByType = async (db, customerId, { lock = false } = {}) => {
  const { rows } = await db.query(`
    SELECT id, container_type, quantity, quantity_returned
    FROM customer_loans
    WHERE customer_id = $1
      AND debt_type = 'NOS_DEBEN'
      AND status IN (1, 2)
      AND quantity > quantity_returned
    ORDER BY date_time_register ASC, id ASC
    ${lock ? 'FOR UPDATE' : ''}
  `, [customerId]);

  const totals = { BALON_GAS: 0, BIDON_AGUA: 0 };
  rows.forEach((loan) => {
    if (totals[loan.container_type] !== undefined) {
      totals[loan.container_type] += Number(loan.quantity) - Number(loan.quantity_returned);
    }
  });
  return { loans: rows, totals };
};

/**
 * Registra la devolución de `quantity` envases de un tipo.
 * @returns {{ container_type, quantity, warehouse_id, pending_before, pending_after }}
 */
const applyCustomerReturn = async (db, {
  customerId,
  containerType,
  quantity,
  warehouseId = null,
  returnedBy,
  userId,
  notes = null,
  collectionOperationId = null
}) => {
  if (!CONTAINER_TYPES.includes(containerType)) throw httpError(400, 'Tipo de envase inválido');
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) throw httpError(400, 'La cantidad devuelta debe ser un número entero mayor a cero');

  const { rows: loans } = await db.query(`
    SELECT id, quantity, quantity_returned
    FROM customer_loans
    WHERE customer_id = $1
      AND container_type = $2
      AND debt_type = 'NOS_DEBEN'
      AND status IN (1, 2)
      AND quantity > quantity_returned
    ORDER BY date_time_register ASC, id ASC
    FOR UPDATE
  `, [customerId, containerType]);

  const pendingBefore = loans.reduce((sum, l) => sum + (Number(l.quantity) - Number(l.quantity_returned)), 0);
  if (pendingBefore === 0) throw httpError(400, `El cliente no tiene ${CONTAINER_LABELS[containerType]} pendientes de devolución`);
  if (qty > pendingBefore) {
    throw httpError(400, `No puede devolver ${qty} ${CONTAINER_LABELS[containerType]}: el cliente solo debe ${pendingBefore}`);
  }

  let remaining = qty;
  for (const loan of loans) {
    if (remaining <= 0) break;
    const loanPending = Number(loan.quantity) - Number(loan.quantity_returned);
    const applied = Math.min(remaining, loanPending);
    const newReturned = Number(loan.quantity_returned) + applied;
    const fullyReturned = newReturned >= Number(loan.quantity);

    await db.query(`
      UPDATE customer_loans
      SET quantity_returned = $2,
          status = $3,
          return_date = CASE WHEN $4::boolean THEN NOW() ELSE return_date END,
          user_id_modification = $5,
          date_time_modification = NOW()
      WHERE id = $1
    `, [loan.id, newReturned, fullyReturned ? 3 : 2, fullyReturned, userId]);

    await db.query(`
      INSERT INTO customer_loan_returns (
        customer_loan_id, customer_id, quantity_returned, returned_by,
        warehouse_id, notes, status, user_id_registration, date_time_registration, collection_operation_id
      ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, NOW(), $8)
    `, [loan.id, customerId, applied, returnedBy, warehouseId, notes, userId, collectionOperationId]);

    remaining -= applied;
  }

  if (warehouseId) {
    await emptyContainerStock.increment(containerType, warehouseId, qty, db);
  }

  return {
    container_type: containerType,
    quantity: qty,
    warehouse_id: warehouseId,
    pending_before: pendingBefore,
    pending_after: pendingBefore - qty
  };
};

module.exports = {
  CONTAINER_TYPES,
  CONTAINER_LABELS,
  getPendingByType,
  applyCustomerReturn
};
