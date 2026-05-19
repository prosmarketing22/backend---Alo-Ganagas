const pool = require('../config/db');
const emptyContainerStock = require('./emptyContainerStockModel');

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
    supplier_id,
    container_type,
    status
  } = filters;

  const offset = (page - 1) * limit;

  let whereClause = `WHERE sl.status != 0`;
  const params = [];
  let paramIndex = 1;

  if (debt_type) {
    whereClause += ` AND sl.debt_type = $${paramIndex++}`;
    params.push(debt_type);
  }

  if (supplier_id) {
    whereClause += ` AND sl.supplier_id = $${paramIndex++}`;
    params.push(supplier_id);
  }

  if (container_type) {
    whereClause += ` AND sl.container_type = $${paramIndex++}`;
    params.push(container_type);
  }

  if (status) {
    whereClause += ` AND sl.status = $${paramIndex++}`;
    params.push(status);
  }

  const countQuery = `
    SELECT COUNT(*) FROM supplier_loans sl
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  const query = `
    SELECT
      sl.id, sl.container_type, sl.supplier_id,
      sl.quantity, sl.quantity_returned, sl.debt_type,
      sl.loan_date, sl.return_date,
      sl.notes, sl.status, sl.user_id_register,
      s.business_name AS supplier_name,
      s.ruc AS supplier_ruc,
      reg_user.full_name AS registered_by_name
    FROM supplier_loans sl
    JOIN suppliers s ON sl.supplier_id = s.id
    LEFT JOIN users reg_user ON sl.user_id_register = reg_user.id
    ${whereClause}
    ORDER BY sl.loan_date DESC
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
      sl.id, sl.container_type, sl.supplier_id,
      sl.quantity, sl.quantity_returned, sl.debt_type,
      sl.loan_date, sl.return_date,
      sl.notes, sl.status, sl.user_id_register, sl.date_time_register,
      s.business_name AS supplier_name,
      s.ruc AS supplier_ruc,
      reg_user.full_name AS registered_by_name
    FROM supplier_loans sl
    JOIN suppliers s ON sl.supplier_id = s.id
    LEFT JOIN users reg_user ON sl.user_id_register = reg_user.id
    WHERE sl.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

const create = async (data, userId) => {
  const {
    container_type,
    supplier_id,
    quantity,
    debt_type,
    loan_date,
    notes
  } = data;

  if (!supplier_id) {
    throw new Error('Debe especificar un proveedor');
  }

  if (!container_type || !['BALON_GAS', 'BIDON_AGUA'].includes(container_type)) {
    throw new Error('Debe especificar un tipo de envase válido (BALON_GAS o BIDON_AGUA)');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const mainWarehouseQuery = await client.query(
      "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
    );
    const mainWarehouseId = mainWarehouseQuery.rows[0]?.id;

    if (!mainWarehouseId) {
      throw new Error('No existe un almacén principal configurado');
    }

    if (debt_type === 'NOS_DEBEN') {
      await emptyContainerStock.decrement(container_type, mainWarehouseId, quantity, client);
    } else if (debt_type === 'DEBEMOS') {
      await emptyContainerStock.increment(container_type, mainWarehouseId, quantity, client);
    }

    const insertQuery = `
      INSERT INTO supplier_loans (
        container_type, supplier_id, quantity, quantity_returned,
        debt_type, loan_date, notes, status, user_id_register
      ) VALUES ($1, $2, $3, 0, $4, $5, $6, 1, $7)
      RETURNING *
    `;
    const values = [
      container_type,
      supplier_id,
      quantity,
      debt_type,
      loan_date || new Date(),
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

const registerReturn = async (id, quantity, userId, warehouseId = null) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const loanQuery = `SELECT * FROM supplier_loans WHERE id = $1`;
    const loanResult = await client.query(loanQuery, [id]);
    const loan = loanResult.rows[0];

    if (!loan) {
      throw new Error('Préstamo no encontrado');
    }

    const pending = loan.quantity - loan.quantity_returned;
    if (quantity > pending) {
      throw new Error('La cantidad a devolver excede lo pendiente');
    }

    let targetWarehouseId = warehouseId;

    if (!targetWarehouseId) {
      const mainWarehouseQuery = await client.query(
        "SELECT id FROM warehouses WHERE is_main = true AND status = 'active' LIMIT 1"
      );
      targetWarehouseId = mainWarehouseQuery.rows[0]?.id;
    }

    if (!targetWarehouseId) {
      throw new Error('No existe un almacén configurado para la operación');
    }

    if (loan.debt_type === 'NOS_DEBEN') {
      await emptyContainerStock.increment(loan.container_type, targetWarehouseId, quantity, client);
    } else if (loan.debt_type === 'DEBEMOS') {
      await emptyContainerStock.decrement(loan.container_type, targetWarehouseId, quantity, client);
    }

    const newQuantityReturned = loan.quantity_returned + quantity;
    const newStatus = newQuantityReturned >= loan.quantity ? 3 : 2;

    const updateQuery = `
      UPDATE supplier_loans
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
      INSERT INTO supplier_loan_returns (
        supplier_loan_id, supplier_id, quantity_returned, returned_by,
        notes, status, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, 'active', $6)
    `;
    await client.query(returnInsertQuery, [
      id,
      loan.supplier_id,
      quantity,
      userId,
      null,
      userId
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
    FROM supplier_loans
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

const getBySupplier = async (supplierId) => {
  const query = `
    SELECT
      sl.id, sl.container_type, sl.quantity, sl.quantity_returned,
      sl.debt_type, sl.loan_date, sl.return_date, sl.status,
      sl.user_id_register,
      (sl.quantity - sl.quantity_returned) AS pending,
      reg_user.full_name AS registered_by_name
    FROM supplier_loans sl
    LEFT JOIN users reg_user ON sl.user_id_register = reg_user.id
    WHERE sl.supplier_id = $1 AND sl.status IN (1, 2)
    ORDER BY sl.loan_date DESC
  `;
  const result = await pool.query(query, [supplierId]);
  return result.rows;
};

const getGroupedBySupplier = async (filters = {}) => {
  const { search, debt_type } = filters;

  let whereClause = `WHERE sl.status != 0`;
  const params = [];
  let paramIndex = 1;

  if (debt_type) {
    whereClause += ` AND sl.debt_type = $${paramIndex++}`;
    params.push(debt_type);
  }

  if (search) {
    whereClause += ` AND (s.business_name ILIKE $${paramIndex} OR s.ruc ILIKE $${paramIndex} OR s.phone ILIKE $${paramIndex})`;
    params.push(`%${search}%`);
    paramIndex++;
  }

  const suppliersQuery = `
    SELECT DISTINCT ON (s.id)
      s.id AS supplier_id,
      s.business_name AS supplier_name,
      s.ruc AS supplier_ruc,
      s.phone AS supplier_phone,
      s.address AS supplier_address,
      (
        SELECT COALESCE(SUM(sl2.quantity - sl2.quantity_returned), 0)
        FROM supplier_loans sl2
        WHERE sl2.supplier_id = s.id AND sl2.status IN (1, 2) AND sl2.debt_type = 'NOS_DEBEN'
      ) AS total_pending_nos_deben,
      (
        SELECT COALESCE(SUM(sl2.quantity - sl2.quantity_returned), 0)
        FROM supplier_loans sl2
        WHERE sl2.supplier_id = s.id AND sl2.status IN (1, 2) AND sl2.debt_type = 'DEBEMOS'
      ) AS total_pending_debemos,
      (
        SELECT COUNT(*)
        FROM supplier_loans sl2
        WHERE sl2.supplier_id = s.id AND sl2.status != 0
      ) AS total_loans
    FROM supplier_loans sl
    JOIN suppliers s ON sl.supplier_id = s.id
    ${whereClause}
    ORDER BY s.id, s.business_name
  `;

  const suppliersResult = await pool.query(suppliersQuery, params);
  const suppliers = suppliersResult.rows;

  const result = await Promise.all(suppliers.map(async (supplier) => {
    const summaryQuery = `
      SELECT
        sl.container_type,
        sl.debt_type,
        SUM(sl.quantity) AS total_quantity,
        SUM(sl.quantity_returned) AS total_returned,
        SUM(sl.quantity - sl.quantity_returned) AS pending
      FROM supplier_loans sl
      WHERE sl.supplier_id = $1 AND sl.status IN (1, 2)
      GROUP BY sl.container_type, sl.debt_type
      HAVING SUM(sl.quantity - sl.quantity_returned) > 0
      ORDER BY sl.container_type
    `;
    const summaryResult = await pool.query(summaryQuery, [supplier.supplier_id]);

    const historyQuery = `
      SELECT
        'PRESTAMO' AS movement_type,
        sl.id,
        sl.container_type,
        sl.quantity,
        sl.quantity_returned,
        (sl.quantity - sl.quantity_returned) AS pending,
        sl.debt_type,
        sl.loan_date AS date,
        sl.status,
        sl.notes,
        reg_user.full_name AS registered_by_name,
        NULL AS returned_by_name
      FROM supplier_loans sl
      LEFT JOIN users reg_user ON sl.user_id_register = reg_user.id
      WHERE sl.supplier_id = $1 AND sl.status != 0

      UNION ALL

      SELECT
        'DEVOLUCION' AS movement_type,
        slr.id,
        sl.container_type,
        slr.quantity_returned AS quantity,
        NULL AS quantity_returned,
        NULL AS pending,
        sl.debt_type,
        slr.date_time_registration AS date,
        NULL AS status,
        slr.notes,
        NULL AS registered_by_name,
        ret_user.full_name AS returned_by_name
      FROM supplier_loan_returns slr
      JOIN supplier_loans sl ON slr.supplier_loan_id = sl.id
      LEFT JOIN users ret_user ON slr.returned_by = ret_user.id
      WHERE sl.supplier_id = $1 AND slr.status = 'active'

      ORDER BY date DESC
    `;
    const historyResult = await pool.query(historyQuery, [supplier.supplier_id]);

    const pendingLoansQuery = `
      SELECT
        sl.id,
        sl.container_type,
        sl.quantity,
        sl.quantity_returned,
        (sl.quantity - sl.quantity_returned) AS pending,
        sl.debt_type,
        sl.loan_date,
        sl.status
      FROM supplier_loans sl
      WHERE sl.supplier_id = $1 AND sl.status IN (1, 2)
      ORDER BY sl.loan_date ASC
    `;
    const pendingLoansResult = await pool.query(pendingLoansQuery, [supplier.supplier_id]);

    // Calcular saldo neto por tipo de contenedor
    // Para un mismo proveedor y tipo de envase: nos_deben - debemos = saldo neto
    const netMap = {};
    for (const item of summaryResult.rows) {
      if (!netMap[item.container_type]) {
        netMap[item.container_type] = { nos_deben: 0, debemos: 0 };
      }
      const pending = parseInt(item.pending) || 0;
      if (item.debt_type === 'NOS_DEBEN') {
        netMap[item.container_type].nos_deben += pending;
      } else {
        netMap[item.container_type].debemos += pending;
      }
    }

    const net_by_type = Object.entries(netMap).map(([containerType, vals]) => {
      const net = vals.nos_deben - vals.debemos;
      return {
        container_type: containerType,
        net,
        debt_type: net >= 0 ? 'NOS_DEBEN' : 'DEBEMOS',
        pending: Math.abs(net)
      };
    }).filter(item => item.pending > 0);

    const totalPendingNet = net_by_type.reduce((sum, item) => sum + item.pending, 0);

    return {
      ...supplier,
      total_pending: totalPendingNet,
      net_by_type,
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

module.exports = {
  getAll,
  getById,
  create,
  registerReturn,
  getSummary,
  getBySupplier,
  getGroupedBySupplier,
  getContainerLabel
};
