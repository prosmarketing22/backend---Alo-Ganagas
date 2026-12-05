const pool = require('../config/db');
const emptyContainerStock = require('./emptyContainerStockModel');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

const CONTAINER_TYPE_LABELS = {
  BALON_GAS: 'Balón de Gas',
  BIDON_AGUA: 'Bidón de Agua'
};

const getContainerLabel = (containerType) => {
  return CONTAINER_TYPE_LABELS[containerType] || containerType;
};

const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    debt_type,
    customer_id,
    container_type,
    status
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE cl.status != 0`;
  const params = [];
  let paramIndex = 1;

  if (debt_type) {
    whereClause += ` AND cl.debt_type = $${paramIndex++}`;
    params.push(debt_type);
  }

  if (customer_id) {
    whereClause += ` AND cl.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (container_type) {
    whereClause += ` AND cl.container_type = $${paramIndex++}`;
    params.push(container_type);
  }

  if (status) {
    whereClause += ` AND cl.status = $${paramIndex++}`;
    params.push(status);
  }

  const countQuery = `
    SELECT COUNT(*) FROM customer_loans cl
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  const query = `
    SELECT
      cl.id, cl.container_type, cl.customer_id, cl.warehouse_id,
      cl.quantity, cl.quantity_returned, cl.debt_type,
      cl.loan_date, cl.return_date, cl.order_id,
      cl.notes, cl.status, cl.user_id_register,
      u.full_name AS customer_name,
      c.dni AS customer_dni,
      reg_user.full_name AS registered_by_name,
      w.name AS warehouse_name
    FROM customer_loans cl
    JOIN customers c ON cl.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    LEFT JOIN users reg_user ON cl.user_id_register = reg_user.id
    LEFT JOIN warehouses w ON cl.warehouse_id = w.id
    ${whereClause}
    ORDER BY cl.loan_date DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

const getById = async (id) => {
  const query = `
    SELECT
      cl.id, cl.container_type, cl.customer_id, cl.warehouse_id,
      cl.quantity, cl.quantity_returned, cl.debt_type,
      cl.loan_date, cl.return_date, cl.order_id,
      cl.notes, cl.status, cl.user_id_register, cl.date_time_register,
      u.full_name AS customer_name,
      c.dni AS customer_dni,
      reg_user.full_name AS registered_by_name,
      w.name AS warehouse_name
    FROM customer_loans cl
    JOIN customers c ON cl.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    LEFT JOIN users reg_user ON cl.user_id_register = reg_user.id
    LEFT JOIN warehouses w ON cl.warehouse_id = w.id
    WHERE cl.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

const create = async (data, userId) => {
  const {
    container_type,
    customer_id,
    warehouse_id,
    quantity,
    debt_type,
    loan_date,
    order_id,
    notes
  } = data;

  if (!customer_id) {
    throw new Error('Debe especificar un cliente');
  }

  if (!warehouse_id) {
    throw new Error('Debe especificar un almacén');
  }

  if (!container_type || !['BALON_GAS', 'BIDON_AGUA'].includes(container_type)) {
    throw new Error('Debe especificar un tipo de envase válido (BALON_GAS o BIDON_AGUA)');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const warehouseQuery = await client.query(
      "SELECT id, name FROM warehouses WHERE id = $1 AND status = 'active'",
      [warehouse_id]
    );
    const warehouse = warehouseQuery.rows[0];

    if (!warehouse) {
      throw new Error('El almacén seleccionado no existe o no está activo');
    }

    if (debt_type === 'NOS_DEBEN') {
      await emptyContainerStock.decrement(container_type, warehouse_id, quantity, client);
    } else if (debt_type === 'DEBEMOS') {
      await emptyContainerStock.increment(container_type, warehouse_id, quantity, client);
    }

    const insertQuery = `
      INSERT INTO customer_loans (
        container_type, customer_id, warehouse_id, quantity, quantity_returned,
        debt_type, loan_date, order_id, notes, status, user_id_register
      ) VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8, 1, $9)
      RETURNING *
    `;
    const values = [
      container_type,
      customer_id,
      warehouse_id,
      quantity,
      debt_type,
      loan_date || new Date(),
      order_id || null,
      notes || null,
      userId
    ];

    const result = await client.query(insertQuery, values);

    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const registerReturn = async (id, quantity, userId, returnedByUserId = null, targetWarehouseId = null) => {
  const client = await pool.connect();
  const actualReturnedBy = returnedByUserId || userId;

  try {
    await client.query('BEGIN');

    const loanQuery = `SELECT * FROM customer_loans WHERE id = $1`;
    const loanResult = await client.query(loanQuery, [id]);
    const loan = loanResult.rows[0];

    if (!loan) {
      throw new Error('Préstamo no encontrado');
    }

    const pending = loan.quantity - loan.quantity_returned;
    if (quantity > pending) {
      throw new Error('La cantidad a devolver excede lo pendiente');
    }

    const warehouseId = targetWarehouseId || loan.warehouse_id;

    if (warehouseId) {
      const warehouseQuery = await client.query(
        "SELECT id, name FROM warehouses WHERE id = $1 AND status = 'active'",
        [warehouseId]
      );
      const warehouse = warehouseQuery.rows[0];

      if (!warehouse) {
        throw new Error('El almacén seleccionado no existe o no está activo');
      }

      if (loan.debt_type === 'NOS_DEBEN') {
        await emptyContainerStock.increment(loan.container_type, warehouseId, quantity, client);
      } else if (loan.debt_type === 'DEBEMOS') {
        await emptyContainerStock.decrement(loan.container_type, warehouseId, quantity, client);
      }
    }

    const newQuantityReturned = loan.quantity_returned + quantity;
    const newStatus = newQuantityReturned >= loan.quantity ? 3 : 2;

    const updateQuery = `
      UPDATE customer_loans
      SET quantity_returned = $2,
          status = $3,
          return_date = ${newStatus === 3 ? 'NOW()' : 'return_date'},
          user_id_modification = $4,
          date_time_modification = NOW()
      WHERE id = $1
      RETURNING *
    `;
    const updateResult = await client.query(updateQuery, [
      id,
      newQuantityReturned,
      newStatus,
      userId
    ]);

    const returnInsertQuery = `
      INSERT INTO customer_loan_returns (
        customer_loan_id, customer_id, quantity_returned, returned_by,
        notes, status, user_id_registration, warehouse_id
      ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
    `;
    await client.query(returnInsertQuery, [
      id,
      loan.customer_id,
      quantity,
      actualReturnedBy,
      null,
      userId,
      warehouseId
    ]);

    await client.query('COMMIT');
    return updateResult.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const getSummary = async () => {
  const query = `
    SELECT
      debt_type,
      container_type,
      COUNT(*) AS total_loans,
      SUM(quantity - quantity_returned) AS total_pending
    FROM customer_loans
    WHERE status IN (1, 2)
    GROUP BY debt_type, container_type
  `;
  const result = await pool.query(query);

  const summary = {
    NOS_DEBEN: { total_loans: 0, total_pending: 0, by_type: {} },
    DEBEMOS: { total_loans: 0, total_pending: 0, by_type: {} }
  };

  result.rows.forEach(r => {
    const loans = parseInt(r.total_loans);
    const pending = parseInt(r.total_pending);
    summary[r.debt_type].total_loans += loans;
    summary[r.debt_type].total_pending += pending;
    summary[r.debt_type].by_type[r.container_type] = {
      total_loans: loans,
      total_pending: pending
    };
  });

  return summary;
};

const getByCustomer = async (customerId) => {
  const query = `
    SELECT
      cl.id, cl.container_type, cl.quantity, cl.quantity_returned,
      cl.debt_type, cl.loan_date, cl.return_date, cl.status,
      cl.user_id_register,
      (cl.quantity - cl.quantity_returned) AS pending,
      reg_user.full_name AS registered_by_name
    FROM customer_loans cl
    LEFT JOIN users reg_user ON cl.user_id_register = reg_user.id
    WHERE cl.customer_id = $1 AND cl.status IN (1, 2)
    ORDER BY cl.loan_date DESC
  `;
  const result = await pool.query(query, [customerId]);
  return result.rows;
};

const getGroupedByCustomer = async (filters = {}) => {
  const { search, debt_type } = filters;

  let whereClause = `WHERE cl.status != 0`;
  const params = [];
  let paramIndex = 1;

  if (debt_type) {
    whereClause += ` AND cl.debt_type = $${paramIndex++}`;
    params.push(debt_type);
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  if (search) {
    const addParam = (value) => {
      params.push(value);
      return `$${paramIndex++}`;
    };
    const haystack = searchHaystackSql(customerSearchColumns('u', 'c'), 'c.reference');
    searchConditions(search, addParam, haystack).forEach((condition) => {
      whereClause += ` AND ${condition}`;
    });
  }

  const customersQuery = `
    SELECT DISTINCT ON (c.id)
      c.id AS customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.address AS customer_address,
      (
        SELECT COALESCE(SUM(cl2.quantity - cl2.quantity_returned), 0)
        FROM customer_loans cl2
        WHERE cl2.customer_id = c.id AND cl2.status IN (1, 2) AND cl2.debt_type = 'NOS_DEBEN'
      ) AS total_pending_nos_deben,
      (
        SELECT COALESCE(SUM(cl2.quantity - cl2.quantity_returned), 0)
        FROM customer_loans cl2
        WHERE cl2.customer_id = c.id AND cl2.status IN (1, 2) AND cl2.debt_type = 'DEBEMOS'
      ) AS total_pending_debemos,
      (
        SELECT COUNT(*)
        FROM customer_loans cl2
        WHERE cl2.customer_id = c.id AND cl2.status != 0
      ) AS total_loans
    FROM customer_loans cl
    JOIN customers c ON cl.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    ${whereClause}
    ORDER BY c.id, u.full_name
  `;

  const customersResult = await pool.query(customersQuery, params);
  const customers = customersResult.rows;

  const result = await Promise.all(customers.map(async (customer) => {
    const summaryQuery = `
      SELECT
        cl.container_type,
        cl.debt_type,
        SUM(cl.quantity) AS total_quantity,
        SUM(cl.quantity_returned) AS total_returned,
        SUM(cl.quantity - cl.quantity_returned) AS pending
      FROM customer_loans cl
      WHERE cl.customer_id = $1 AND cl.status IN (1, 2)
      GROUP BY cl.container_type, cl.debt_type
      HAVING SUM(cl.quantity - cl.quantity_returned) > 0
      ORDER BY cl.container_type
    `;
    const summaryResult = await pool.query(summaryQuery, [customer.customer_id]);

    const historyQuery = `
      SELECT
        'PRESTAMO' AS movement_type,
        cl.id,
        cl.container_type,
        cl.quantity,
        cl.quantity_returned,
        (cl.quantity - cl.quantity_returned) AS pending,
        cl.debt_type,
        cl.loan_date AS date,
        cl.status,
        cl.notes,
        reg_user.full_name AS registered_by_name,
        NULL AS returned_by_name
      FROM customer_loans cl
      LEFT JOIN users reg_user ON cl.user_id_register = reg_user.id
      WHERE cl.customer_id = $1 AND cl.status != 0

      UNION ALL

      SELECT
        'DEVOLUCION' AS movement_type,
        clr.id,
        cl.container_type,
        clr.quantity_returned AS quantity,
        NULL AS quantity_returned,
        NULL AS pending,
        cl.debt_type,
        clr.date_time_registration AS date,
        NULL AS status,
        clr.notes,
        NULL AS registered_by_name,
        ret_user.full_name AS returned_by_name
      FROM customer_loan_returns clr
      JOIN customer_loans cl ON clr.customer_loan_id = cl.id
      LEFT JOIN users ret_user ON clr.returned_by = ret_user.id
      WHERE cl.customer_id = $1 AND clr.status = 'active'

      ORDER BY date DESC
    `;
    const historyResult = await pool.query(historyQuery, [customer.customer_id]);

    const pendingLoansQuery = `
      SELECT
        cl.id,
        cl.container_type,
        cl.quantity,
        cl.quantity_returned,
        (cl.quantity - cl.quantity_returned) AS pending,
        cl.debt_type,
        cl.loan_date,
        cl.status
      FROM customer_loans cl
      WHERE cl.customer_id = $1 AND cl.status IN (1, 2)
      ORDER BY cl.loan_date ASC
    `;
    const pendingLoansResult = await pool.query(pendingLoansQuery, [customer.customer_id]);

    return {
      ...customer,
      total_pending: parseInt(customer.total_pending_nos_deben) + parseInt(customer.total_pending_debemos),
      summary_by_type: summaryResult.rows,
      history: historyResult.rows,
      pending_loans: pendingLoansResult.rows
    };
  }));

  return result.sort((a, b) => {
    if (a.total_pending > 0 && b.total_pending === 0) return -1;
    if (a.total_pending === 0 && b.total_pending > 0) return 1;
    return b.total_pending - a.total_pending;
  });
};

const getReturnsHistory = async (loanId) => {
  const query = `
    SELECT
      clr.id,
      clr.customer_loan_id,
      clr.quantity_returned,
      clr.notes,
      clr.date_time_registration,
      u.full_name AS returned_by_name,
      u.id AS returned_by_id
    FROM customer_loan_returns clr
    LEFT JOIN users u ON clr.returned_by = u.id
    WHERE clr.customer_loan_id = $1 AND clr.status = 'active'
    ORDER BY clr.date_time_registration DESC
  `;
  const result = await pool.query(query, [loanId]);
  return result.rows;
};

module.exports = {
  getAll,
  getById,
  create,
  registerReturn,
  getSummary,
  getByCustomer,
  getReturnsHistory,
  getGroupedByCustomer,
  getContainerLabel
};
