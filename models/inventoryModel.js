const pool = require('../config/db');
const inventoryService = require('../services/inventoryService');
const emptyContainerStock = require('./emptyContainerStockModel');
const { toStartOfDayUTC, toEndOfDayUTC } = require('../utils/dateUtils');

/**
 * Obtener todos los movimientos de inventario con paginación y filtros
 */
const getAll = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    product_id,
    warehouse_id,
    movement_type,
    supplier_id,
    order_id,
    start_date,
    end_date
  } = filters;

  const offset = (page - 1) * limit;

  let query = `
    SELECT
      im.id, im.product_id, im.warehouse_id, im.movement_type,
      im.quantity, im.quantity_full, im.quantity_empty,
      im.previous_stock, im.new_stock, im.supplier_id, im.order_id,
      im.reason, im.reference_document, im.status,
      im.user_id_register, im.date_time_register,
      im.empties_given, im.purchase_id, pu.purchase_number,
      p.code AS product_code, p.name AS product_name, p.product_type,
      w.name AS warehouse_name,
      s.trade_name AS supplier_name,
      reg_user.full_name AS registered_by_name
    FROM inventory_movements im
    JOIN products p ON im.product_id = p.id
    LEFT JOIN warehouses w ON im.warehouse_id = w.id
    LEFT JOIN suppliers s ON im.supplier_id = s.id
    LEFT JOIN purchases pu ON im.purchase_id = pu.id
    LEFT JOIN users reg_user ON im.user_id_register = reg_user.id
    WHERE im.status != 0
      AND p.status <> 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (product_id) {
    query += ` AND im.product_id = $${paramIndex++}`;
    params.push(product_id);
  }

  if (warehouse_id) {
    query += ` AND im.warehouse_id = $${paramIndex++}`;
    params.push(warehouse_id);
  }

  if (movement_type) {
    // Manejar filtro especial para VENTA (que es SALIDA con order_id)
    if (movement_type === 'VENTA') {
      // Ventas: salidas que tienen un pedido asociado
      query += ` AND im.movement_type = 'SALIDA' AND im.order_id IS NOT NULL`;
    } else if (movement_type === 'COMPRA') {
      // Compras a proveedores (módulo de compras) y sus anulaciones
      query += ` AND im.purchase_id IS NOT NULL`;
    } else if (movement_type === 'SALIDA') {
      // Salidas manuales: salidas sin pedido ni compra asociada
      query += ` AND im.movement_type = 'SALIDA' AND im.order_id IS NULL AND im.purchase_id IS NULL`;
    } else {
      // Otros tipos: ENTRADA, AJUSTE, TRANSFERENCIA
      query += ` AND im.movement_type = $${paramIndex++}`;
      params.push(movement_type);
    }
  }

  if (supplier_id) {
    query += ` AND im.supplier_id = $${paramIndex++}`;
    params.push(supplier_id);
  }

  if (order_id) {
    query += ` AND im.order_id = $${paramIndex++}`;
    params.push(order_id);
  }

  if (start_date) {
    // Convertir fecha local Lima a UTC (inicio del día)
    const startDateTimeUTC = toStartOfDayUTC(start_date);
    query += ` AND im.date_time_register >= $${paramIndex++}`;
    params.push(startDateTimeUTC);
  }

  if (end_date) {
    // Convertir fecha local Lima a UTC (fin del día)
    const endDateTimeUTC = toEndOfDayUTC(end_date);
    query += ` AND im.date_time_register <= $${paramIndex++}`;
    params.push(endDateTimeUTC);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY im.date_time_register DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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

/**
 * Obtener movimiento por ID
 */
const getById = async (id) => {
  const query = `
    SELECT
      im.id, im.product_id, im.warehouse_id, im.movement_type,
      im.quantity, im.quantity_full, im.quantity_empty,
      im.previous_stock, im.new_stock, im.supplier_id, im.order_id,
      im.reason, im.reference_document, im.status,
      im.user_id_register, im.date_time_register,
      im.empties_given, im.purchase_id, pu.purchase_number,
      p.code AS product_code, p.name AS product_name, p.product_type,
      w.name AS warehouse_name,
      s.trade_name AS supplier_name,
      reg_user.full_name AS registered_by_name
    FROM inventory_movements im
    JOIN products p ON im.product_id = p.id
    LEFT JOIN warehouses w ON im.warehouse_id = w.id
    LEFT JOIN suppliers s ON im.supplier_id = s.id
    LEFT JOIN purchases pu ON im.purchase_id = pu.id
    LEFT JOIN users reg_user ON im.user_id_register = reg_user.id
    WHERE im.id = $1
      AND p.status <> 'deleted'
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Crear movimiento de inventario
 */
const create = async (data, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const movement = await inventoryService.updateStock(data, userId, client);

    await client.query('COMMIT');
    return movement;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener movimientos por producto
 */
const getByProduct = async (productId, limit = 50) => {
  const query = `
    SELECT
      im.id, im.movement_type, im.quantity, im.quantity_full, im.quantity_empty,
      im.previous_stock, im.new_stock, im.reason, im.reference_document,
      im.date_time_register, im.user_id_register,
      w.name AS warehouse_name,
      s.trade_name AS supplier_name,
      reg_user.full_name AS registered_by_name
    FROM inventory_movements im
    LEFT JOIN warehouses w ON im.warehouse_id = w.id
    LEFT JOIN suppliers s ON im.supplier_id = s.id
    LEFT JOIN users reg_user ON im.user_id_register = reg_user.id
    WHERE im.product_id = $1 AND im.status = 1
    ORDER BY im.date_time_register DESC
    LIMIT $2
  `;
  const result = await pool.query(query, [productId, limit]);
  return result.rows;
};

/**
 * Obtener resumen de inventario por almacén
 */
const getSummary = async () => {
  const warehouseQuery = `
    SELECT
      w.id AS warehouse_id,
      w.name AS warehouse_name,
      COUNT(DISTINCT pws.product_id) AS total_products,
      COALESCE(SUM(pws.available_stock), 0) AS total_available,
      SUM(CASE WHEN pws.available_stock <= pws.minimum_stock THEN 1 ELSE 0 END) AS low_stock_count
    FROM warehouses w
    LEFT JOIN product_warehouse_stock pws ON w.id = pws.warehouse_id
    LEFT JOIN products p ON pws.product_id = p.id AND p.status = 'active'
    WHERE w.status = 'active'
    GROUP BY w.id, w.name
    ORDER BY w.name
  `;
  const warehouseResult = await pool.query(warehouseQuery);

  const emptyQuery = `
    SELECT warehouse_id, container_type, empty_stock
    FROM empty_container_stock
  `;
  const emptyResult = await pool.query(emptyQuery);

  const emptyByWarehouse = {};
  emptyResult.rows.forEach(row => {
    if (!emptyByWarehouse[row.warehouse_id]) {
      emptyByWarehouse[row.warehouse_id] = {};
    }
    emptyByWarehouse[row.warehouse_id][row.container_type] = row.empty_stock;
  });

  return warehouseResult.rows.map(w => {
    const empties = emptyByWarehouse[w.warehouse_id] || {};
    const balones = empties.BALON_GAS || 0;
    const bidones = empties.BIDON_AGUA || 0;

    return {
      ...w,
      total_empty_balones: balones,
      total_empty_bidones: bidones,
      total_empty: balones + bidones
    };
  });
};

/**
 * Obtener saldo NETO por TIPO DE PRODUCTO con un proveedor
 *
 * LOGICA DE SALDO NETO POR TIPO:
 * - Se calcula el saldo neto para BALONES DE GAS
 * - Se calcula el saldo neto para BIDONES DE AGUA
 * - Cada tipo tiene UN SOLO saldo (positivo = nos deben, negativo = debemos)
 */
const getSupplierEmptyBalance = async (supplierId, productType = null) => {
  const query = `
    SELECT
      sl.container_type,
      sl.debt_type,
      SUM(sl.quantity - sl.quantity_returned) AS pending_quantity
    FROM supplier_loans sl
    WHERE sl.supplier_id = $1
      AND sl.status IN (1, 2)
      AND (sl.quantity - sl.quantity_returned) > 0
    GROUP BY sl.container_type, sl.debt_type
    ORDER BY sl.container_type
  `;

  const result = await pool.query(query, [supplierId]);

  const saldosPorTipo = {
    BALON_GAS: { nos_deben: 0, debemos: 0 },
    BIDON_AGUA: { nos_deben: 0, debemos: 0 }
  };

  result.rows.forEach(row => {
    const pending = parseInt(row.pending_quantity) || 0;

    if (saldosPorTipo[row.container_type]) {
      if (row.debt_type === 'NOS_DEBEN') {
        saldosPorTipo[row.container_type].nos_deben += pending;
      } else if (row.debt_type === 'DEBEMOS') {
        saldosPorTipo[row.container_type].debemos += pending;
      }
    }
  });

  return {
    BALON_GAS: {
      saldo_neto: saldosPorTipo.BALON_GAS.nos_deben - saldosPorTipo.BALON_GAS.debemos,
      nombre: 'Balones de Gas'
    },
    BIDON_AGUA: {
      saldo_neto: saldosPorTipo.BIDON_AGUA.nos_deben - saldosPorTipo.BIDON_AGUA.debemos,
      nombre: 'Bidones de Agua'
    }
  };
};

/**
 * Transferir productos entre almacenes
 */
const createTransfer = async (data, userId) => {
  const {
    items,
    empty_items,
    source_warehouse_id,
    destination_warehouse_id,
    reason,
    reference_document
  } = data;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const transferResults = [];

    // Transferir productos llenos (por producto)
    if (items && items.length > 0) {
      for (const item of items) {
        const { product_id, quantity_full = 0 } = item;

        if (quantity_full <= 0) continue;

        const productQuery = await client.query(
          'SELECT id, product_type, name FROM products WHERE id = $1',
          [product_id]
        );
        const product = productQuery.rows[0];

        if (!product) {
          throw new Error(`Producto con ID ${product_id} no encontrado`);
        }

        const sourceStockQuery = `
          SELECT available_stock
          FROM product_warehouse_stock
          WHERE product_id = $1 AND warehouse_id = $2
        `;
        const sourceStockResult = await client.query(sourceStockQuery, [product_id, source_warehouse_id]);
        const sourceStock = sourceStockResult.rows[0];

        if (!sourceStock) {
          throw new Error(`No hay stock del producto ${product.name} en el almacén de origen`);
        }

        if (sourceStock.available_stock < quantity_full) {
          throw new Error(
            `Stock insuficiente de ${product.name} en almacén origen. ` +
            `Disponible: ${sourceStock.available_stock}, Solicitado: ${quantity_full}`
          );
        }

        await client.query(`
          INSERT INTO product_warehouse_stock (product_id, warehouse_id, available_stock, minimum_stock)
          VALUES ($1, $2, 0, 5)
          ON CONFLICT (product_id, warehouse_id) DO NOTHING
        `, [product_id, destination_warehouse_id]);

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = available_stock - $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [quantity_full, product_id, source_warehouse_id]);

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = available_stock + $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [quantity_full, product_id, destination_warehouse_id]);

        await client.query(`
          UPDATE products
          SET available_stock = COALESCE((
                SELECT SUM(available_stock)
                FROM product_warehouse_stock
                WHERE product_id = $1
              ), 0),
              user_id_modification = $2,
              date_time_modification = NOW()
          WHERE id = $1
        `, [product_id, userId]);

        const newGlobalStockResult = await client.query(
          'SELECT available_stock FROM products WHERE id = $1',
          [product_id]
        );
        const newGlobalStock = newGlobalStockResult.rows[0].available_stock;

        const movementQuery = `
          INSERT INTO inventory_movements (
            product_id, warehouse_id, destination_warehouse_id, movement_type, quantity,
            quantity_full, quantity_empty, previous_stock, new_stock,
            reason, reference_document, status, user_id_register
          ) VALUES ($1, $2, $3, 'TRANSFERENCIA', $4::numeric, $4::integer, 0, $5, $6, $7, $8, 1, $9)
          RETURNING *
        `;

        const movement = await client.query(movementQuery, [
          product_id,
          source_warehouse_id,
          destination_warehouse_id,
          quantity_full,
          sourceStock.available_stock,
          newGlobalStock,
          reason || 'Transferencia entre almacenes',
          reference_document || null,
          userId
        ]);

        transferResults.push({
          type: 'product',
          product_id,
          product_name: product.name,
          quantity_full,
          source_warehouse_id,
          destination_warehouse_id,
          movement: movement.rows[0]
        });
      }
    }

    // Transferir vacíos (por tipo de envase)
    if (empty_items && empty_items.length > 0) {
      for (const emptyItem of empty_items) {
        const { container_type, quantity } = emptyItem;

        if (!quantity || quantity <= 0) continue;
        if (!['BALON_GAS', 'BIDON_AGUA'].includes(container_type)) continue;

        await emptyContainerStock.transfer(
          container_type, source_warehouse_id, destination_warehouse_id, quantity, client
        );

        transferResults.push({
          type: 'empty_container',
          container_type,
          quantity,
          source_warehouse_id,
          destination_warehouse_id
        });
      }
    }

    await client.query('COMMIT');
    return transferResults;

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener historial de transferencias entre almacenes
 */
const getTransfers = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    product_id,
    source_warehouse_id,
    destination_warehouse_id,
    start_date,
    end_date
  } = filters;

  const offset = (page - 1) * limit;

  let query = `
    SELECT
      im.id,
      im.product_id,
      im.warehouse_id AS source_warehouse_id,
      im.destination_warehouse_id,
      im.quantity_full,
      im.quantity_empty,
      im.reason,
      im.reference_document,
      im.date_time_register,
      im.user_id_register,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      ws.name AS source_warehouse_name,
      wd.name AS destination_warehouse_name,
      u.name AS registered_by_name
    FROM inventory_movements im
    JOIN products p ON im.product_id = p.id AND p.status <> 'deleted'
    LEFT JOIN warehouses ws ON im.warehouse_id = ws.id
    LEFT JOIN warehouses wd ON im.destination_warehouse_id = wd.id
    LEFT JOIN users u ON im.user_id_register = u.id
    WHERE im.movement_type = 'TRANSFERENCIA'
      AND im.status = 1
  `;
  const params = [];
  let paramIndex = 1;

  if (product_id) {
    query += ` AND im.product_id = $${paramIndex++}`;
    params.push(product_id);
  }

  if (source_warehouse_id) {
    query += ` AND im.warehouse_id = $${paramIndex++}`;
    params.push(source_warehouse_id);
  }

  if (destination_warehouse_id) {
    query += ` AND im.destination_warehouse_id = $${paramIndex++}`;
    params.push(destination_warehouse_id);
  }

  if (start_date) {
    // Convertir fecha local Lima a UTC (inicio del día)
    const startDateTimeUTC = toStartOfDayUTC(start_date);
    query += ` AND im.date_time_register >= $${paramIndex++}`;
    params.push(startDateTimeUTC);
  }

  if (end_date) {
    // Convertir fecha local Lima a UTC (fin del día)
    const endDateTimeUTC = toEndOfDayUTC(end_date);
    query += ` AND im.date_time_register <= $${paramIndex++}`;
    params.push(endDateTimeUTC);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY im.date_time_register DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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

/**
 * Preview de ajuste de inventario (muestra diferencias sin aplicar cambios)
 */
const previewAdjustment = async (warehouseId, items) => {
  if (!warehouseId) {
    throw new Error('El almacén es requerido para el preview de ajuste');
  }

  const adjustments = [];
  let productsWithDifferences = 0;

  for (const item of items) {
    const { product_id, quantity_full = 0 } = item;

    const stockQuery = `
      SELECT
        pws.available_stock AS current_full,
        p.name AS product_name,
        p.code AS product_code,
        p.product_type,
        p.balloon_type
      FROM product_warehouse_stock pws
      JOIN products p ON pws.product_id = p.id
      WHERE pws.product_id = $1 AND pws.warehouse_id = $2
    `;

    const stockResult = await pool.query(stockQuery, [product_id, warehouseId]);
    const currentStock = stockResult.rows[0];

    if (!currentStock) {
      const productInfo = await pool.query(
        'SELECT name, code, product_type, balloon_type FROM products WHERE id = $1',
        [product_id]
      );

      if (productInfo.rows.length === 0) continue;

      const product = productInfo.rows[0];
      const diffFull = quantity_full - 0;

      if (diffFull !== 0) {
        productsWithDifferences++;
      }

      adjustments.push({
        product_id,
        product_code: product.code,
        product_name: product.name,
        product_type: product.product_type,
        balloon_type: product.balloon_type,
        current_full: 0,
        new_full: quantity_full,
        diff_full: diffFull
      });
    } else {
      const diffFull = quantity_full - currentStock.current_full;

      if (diffFull !== 0) {
        productsWithDifferences++;
      }

      adjustments.push({
        product_id,
        product_code: currentStock.product_code,
        product_name: currentStock.product_name,
        product_type: currentStock.product_type,
        balloon_type: currentStock.balloon_type,
        current_full: currentStock.current_full,
        new_full: quantity_full,
        diff_full: diffFull
      });
    }
  }

  return {
    adjustments,
    summary: {
      total_products: adjustments.length,
      products_with_differences: productsWithDifferences
    }
  };
};

/**
 * Registrar intercambio de vacíos con proveedor durante entrada de inventario
 *
 * LOGICA DE SALDO NETO POR TIPO DE PRODUCTO:
 * - Se calcula el saldo neto del TIPO DE PRODUCTO específico
 * - Se aplica la diferencia de la operación
 * - Se cierra los préstamos activos de ESE TIPO
 * - Se crea UN registro con el saldo neto resultante para ESE TIPO
 *
 * Entrada:
 * - quantity_full: Llenos que recibimos
 * - empties_given: Vacíos que entregamos
 *
 * Calculo:
 * - diferencia = vacíos_entregados - llenos_recibidos
 * - Si diferencia > 0 → Nos deben (dimos de más)
 * - Si diferencia < 0 → Debemos (dimos de menos)
 * - Si diferencia = 0 → Intercambio justo
 */
const registerSupplierEmptyExchange = async (data, userId, client = pool) => {
  const {
    supplier_id,
    product_id,
    quantity_full = 0,
    empties_given = 0,
    inventory_movement_id,
    notes
  } = data;

  const productQuery = await client.query(
    'SELECT product_type FROM products WHERE id = $1',
    [product_id]
  );
  const containerType = productQuery.rows[0]?.product_type;

  if (!containerType || (containerType !== 'BALON_GAS' && containerType !== 'BIDON_AGUA')) {
    return null;
  }

  const diferencia = empties_given - quantity_full;

  const balanceQuery = `
    SELECT
      sl.id,
      sl.debt_type,
      sl.quantity,
      sl.quantity_returned,
      (sl.quantity - sl.quantity_returned) AS pending
    FROM supplier_loans sl
    WHERE sl.supplier_id = $1
      AND sl.container_type = $2
      AND sl.status IN (1, 2)
      AND (sl.quantity - sl.quantity_returned) > 0
    ORDER BY sl.loan_date ASC
  `;
  const balanceResult = await client.query(balanceQuery, [supplier_id, containerType]);

  let saldoNetoAnterior = 0;
  balanceResult.rows.forEach(row => {
    const pending = parseInt(row.pending) || 0;
    if (row.debt_type === 'NOS_DEBEN') {
      saldoNetoAnterior += pending;
    } else {
      saldoNetoAnterior -= pending;
    }
  });

  const saldoNetoNuevo = saldoNetoAnterior + diferencia;

  if (diferencia === 0) {
    return {
      container_type: containerType,
      llenos_recibidos: quantity_full,
      vacios_entregados: empties_given,
      diferencia: 0,
      saldo_anterior: saldoNetoAnterior,
      saldo_nuevo: saldoNetoAnterior
    };
  }

  for (const row of balanceResult.rows) {
    const pending = parseInt(row.pending) || 0;

    await client.query(`
      INSERT INTO supplier_loan_returns (
        supplier_loan_id, supplier_id, quantity_returned, returned_by, notes, user_id_registration
      ) VALUES ($1, $2, $3, $4, $5, $6)
    `, [
      row.id,
      supplier_id,
      pending,
      userId,
      `Consolidacion por Mov. #${inventory_movement_id}`,
      userId
    ]);

    await client.query(`
      UPDATE supplier_loans
      SET quantity_returned = quantity,
          status = 3,
          return_date = NOW(),
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [row.id, userId]);
  }

  if (saldoNetoNuevo !== 0) {
    const tipoDeuda = saldoNetoNuevo > 0 ? 'NOS_DEBEN' : 'DEBEMOS';
    const cantidadDeuda = Math.abs(saldoNetoNuevo);

    await client.query(`
      INSERT INTO supplier_loans (
        container_type, supplier_id, quantity, quantity_returned, debt_type,
        notes, status, user_id_register
      ) VALUES ($1, $2, $3, 0, $4, $5, 1, $6)
    `, [
      containerType,
      supplier_id,
      cantidadDeuda,
      tipoDeuda,
      notes || `Saldo neto ${containerType} - Mov. #${inventory_movement_id}`,
      userId
    ]);
  }

  return {
    container_type: containerType,
    llenos_recibidos: quantity_full,
    vacios_entregados: empties_given,
    diferencia,
    saldo_anterior: saldoNetoAnterior,
    saldo_nuevo: saldoNetoNuevo
  };
};

/**
 * Registrar salida de vacíos genéricos (sin distinguir por marca)
 * Distribuye la resta entre los productos del tipo especificado que tengan stock de vacíos
 */
const createGenericEmptyExit = async (data, userId) => {
  const {
    warehouse_id,
    product_type,
    quantity_empty,
    reason,
    reference_document
  } = data;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await emptyContainerStock.decrement(product_type, warehouse_id, quantity_empty, client);

    await client.query('COMMIT');

    return [{
      container_type: product_type,
      warehouse_id,
      quantity_empty,
      reason: reason || `Salida de ${quantity_empty} vacíos de ${emptyContainerStock.getContainerLabel(product_type)}`,
      reference_document: reference_document || null
    }];

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener stock de productos por almacén para cuadre de inventario
 */
const getStockForReconciliation = async (warehouseId) => {
  const productsQuery = `
    SELECT
      p.id AS product_id,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      p.balloon_type,
      mu.abbreviation AS unit_abbreviation,
      mu.name AS unit_name,
      COALESCE(pws.available_stock, 0) AS stock_system
    FROM products p
    LEFT JOIN product_warehouse_stock pws
      ON p.id = pws.product_id AND pws.warehouse_id = $1
    LEFT JOIN measurement_units mu ON p.unit_id = mu.id
    WHERE p.status = 'active'
    ORDER BY
      CASE p.product_type
        WHEN 'BALON_GAS' THEN 1
        WHEN 'BIDON_AGUA' THEN 2
        ELSE 3
      END,
      p.name
  `;
  const productsResult = await pool.query(productsQuery, [warehouseId]);

  const emptyQuery = `
    SELECT container_type, empty_stock
    FROM empty_container_stock
    WHERE warehouse_id = $1
  `;
  const emptyResult = await pool.query(emptyQuery, [warehouseId]);

  const emptyByType = {};
  emptyResult.rows.forEach(row => {
    emptyByType[row.container_type] = row.empty_stock;
  });

  return {
    products: productsResult.rows,
    empty_containers: [
      { container_type: 'BALON_GAS', label: 'Balones de Gas Vacíos', empty_system: emptyByType.BALON_GAS || 0 },
      { container_type: 'BIDON_AGUA', label: 'Bidones de Agua Vacíos', empty_system: emptyByType.BIDON_AGUA || 0 }
    ]
  };
};

/**
 * Control de balones de gas (dashboard "Cuadre de Inventario").
 *
 * - Llenos por marca y tipo (NORMAL/PREMIUM) y vacíos en almacén: respetan el
 *   almacén elegido (warehouseId = null → todos los almacenes activos).
 * - "control": siempre de toda la empresa. Total de balones PROPIOS en control =
 *     llenos + vacíos en almacén + clientes nos deben + proveedores nos deben
 *     − debemos a proveedores − debemos a clientes
 *   Los préstamos "DEBEMOS" suman al stock de vacíos al registrarse (son balones
 *   de terceros que están físicamente con nosotros), por eso se restan: no son
 *   patrimonio de Aló Ganagas.
 * - suppliers: detalle por proveedor de lo que nos deben / les debemos (solo balones).
 */
const getCylinderControl = async (warehouseId = null) => {
  const toNum = (v) => Number(v) || 0;

  // Se parte del catálogo de marcas: toda marca activa de tipo BALON_GAS tiene
  // su tarjeta aunque aún no tenga productos/stock. También se incluyen marcas
  // de otro tipo/estado que tengan productos de gas activos, para que la suma
  // por marca siempre cuadre con el total de llenos.
  const fullResult = await pool.query(`
    SELECT
      b.id AS brand_id,
      b.name AS brand_name,
      pws.warehouse_id,
      CASE WHEN p.balloon_type = 'PREMIUM' THEN 'PREMIUM' ELSE 'NORMAL' END AS balloon_type,
      COALESCE(SUM(pws.available_stock), 0) AS quantity
    FROM brands b
    LEFT JOIN products p
      ON p.brand_id = b.id
      AND p.product_type = 'BALON_GAS'
      AND p.status = 'active'
    LEFT JOIN product_warehouse_stock pws
      ON pws.product_id = p.id
      AND pws.warehouse_id IN (SELECT id FROM warehouses WHERE status = 'active')
    WHERE (b.status = 'active' AND b.product_type = 'BALON_GAS')
       OR p.id IS NOT NULL
    GROUP BY b.id, b.name, pws.warehouse_id, 4
  `);

  const emptyResult = await pool.query(`
    SELECT ecs.warehouse_id, ecs.empty_stock
    FROM empty_container_stock ecs
    JOIN warehouses w ON w.id = ecs.warehouse_id
    WHERE ecs.container_type = 'BALON_GAS' AND w.status = 'active'
  `);

  const customerLoansResult = await pool.query(`
    SELECT debt_type, COALESCE(SUM(quantity - quantity_returned), 0) AS pending
    FROM customer_loans
    WHERE container_type = 'BALON_GAS' AND status IN (1, 2)
    GROUP BY debt_type
  `);

  const supplierLoansResult = await pool.query(`
    SELECT
      s.id AS supplier_id,
      s.business_name AS supplier_name,
      s.ruc AS supplier_ruc,
      COALESCE(SUM(sl.quantity - sl.quantity_returned) FILTER (WHERE sl.debt_type = 'NOS_DEBEN'), 0) AS owes_us,
      COALESCE(SUM(sl.quantity - sl.quantity_returned) FILTER (WHERE sl.debt_type = 'DEBEMOS'), 0) AS we_owe
    FROM supplier_loans sl
    JOIN suppliers s ON s.id = sl.supplier_id
    WHERE sl.container_type = 'BALON_GAS' AND sl.status IN (1, 2)
    GROUP BY s.id, s.business_name, s.ruc
    HAVING SUM(sl.quantity - sl.quantity_returned) > 0
  `);

  let warehouse = null;
  if (warehouseId) {
    const whResult = await pool.query('SELECT id, name FROM warehouses WHERE id = $1', [warehouseId]);
    warehouse = whResult.rows[0] || null;
  }

  // Llenos por marca (filtrados por almacén) + total global
  const brandMap = new Map();
  let globalFull = 0;
  fullResult.rows.forEach(row => {
    const qty = toNum(row.quantity);
    if (row.warehouse_id !== null) globalFull += qty;

    if (!brandMap.has(row.brand_id)) {
      brandMap.set(row.brand_id, {
        brand_id: row.brand_id,
        brand_name: row.brand_name,
        normal: 0,
        premium: 0,
        total: 0
      });
    }
    const inScope = row.warehouse_id !== null &&
      (!warehouseId || Number(row.warehouse_id) === Number(warehouseId));
    if (!inScope) return;

    const brand = brandMap.get(row.brand_id);
    if (row.balloon_type === 'PREMIUM') brand.premium += qty;
    else brand.normal += qty;
    brand.total += qty;
  });

  const byBrand = [...brandMap.values()].sort(
    (a, b) => b.total - a.total || a.brand_name.localeCompare(b.brand_name, 'es')
  );
  const full = byBrand.reduce(
    (acc, b) => ({
      normal: acc.normal + b.normal,
      premium: acc.premium + b.premium,
      total: acc.total + b.total
    }),
    { normal: 0, premium: 0, total: 0 }
  );

  // Vacíos en almacén (filtrados) + total global
  let emptyInScope = 0;
  let globalEmpty = 0;
  emptyResult.rows.forEach(row => {
    const qty = toNum(row.empty_stock);
    globalEmpty += qty;
    if (!warehouseId || Number(row.warehouse_id) === Number(warehouseId)) emptyInScope += qty;
  });

  const customerPending = { NOS_DEBEN: 0, DEBEMOS: 0 };
  customerLoansResult.rows.forEach(row => {
    customerPending[row.debt_type] = toNum(row.pending);
  });

  const suppliers = supplierLoansResult.rows
    .map(row => {
      const owesUs = toNum(row.owes_us);
      const weOwe = toNum(row.we_owe);
      return {
        supplier_id: row.supplier_id,
        supplier_name: row.supplier_name,
        supplier_ruc: row.supplier_ruc,
        owes_us: owesUs,
        we_owe: weOwe,
        net: owesUs - weOwe
      };
    })
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.supplier_name.localeCompare(b.supplier_name, 'es'));

  const suppliersOweUs = suppliers.reduce((sum, s) => sum + s.owes_us, 0);
  const weOweSuppliers = suppliers.reduce((sum, s) => sum + s.we_owe, 0);

  const totalInControl =
    globalFull +
    globalEmpty +
    customerPending.NOS_DEBEN +
    suppliersOweUs -
    weOweSuppliers -
    customerPending.DEBEMOS;

  return {
    generated_at: new Date().toISOString(),
    warehouse,
    full: { by_brand: byBrand, ...full },
    empty_in_warehouse: emptyInScope,
    control: {
      full_total: globalFull,
      empty_in_warehouse: globalEmpty,
      customers_owe_us: customerPending.NOS_DEBEN,
      we_owe_customers: customerPending.DEBEMOS,
      suppliers_owe_us: suppliersOweUs,
      we_owe_suppliers: weOweSuppliers,
      total_in_control: totalInControl
    },
    suppliers
  };
};

/**
 * Stock en sistema por producto, de solo lectura, para comparar con el conteo
 * físico (App del Repartidor). warehouseId = null → suma de los almacenes activos.
 * Solo columnas operativas: sin costos ni precios.
 */
const getStockSnapshot = async (warehouseId = null) => {
  const toNum = (v) => Number(v) || 0;

  const productsResult = await pool.query(`
    SELECT
      p.id AS product_id,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      CASE
        WHEN p.product_type <> 'BALON_GAS' THEN NULL
        WHEN p.balloon_type = 'PREMIUM' THEN 'PREMIUM'
        ELSE 'NORMAL'
      END AS balloon_type,
      b.id AS brand_id,
      b.name AS brand_name,
      mu.abbreviation AS unit_abbreviation,
      COALESCE(SUM(pws.available_stock), 0) AS stock
    FROM products p
    LEFT JOIN brands b ON b.id = p.brand_id
    LEFT JOIN measurement_units mu ON mu.id = p.unit_id
    LEFT JOIN product_warehouse_stock pws
      ON pws.product_id = p.id
      AND pws.warehouse_id IN (SELECT id FROM warehouses WHERE status = 'active')
      AND ($1::int IS NULL OR pws.warehouse_id = $1::int)
    WHERE p.status = 'active'
    GROUP BY p.id, b.id, b.name, mu.abbreviation
    ORDER BY
      CASE p.product_type WHEN 'BALON_GAS' THEN 1 WHEN 'BIDON_AGUA' THEN 2 ELSE 3 END,
      b.name NULLS LAST,
      CASE WHEN p.balloon_type = 'PREMIUM' THEN 2 ELSE 1 END,
      p.name
  `, [warehouseId]);

  const emptyResult = await pool.query(`
    SELECT ecs.container_type, COALESCE(SUM(ecs.empty_stock), 0) AS empty_stock
    FROM empty_container_stock ecs
    JOIN warehouses w ON w.id = ecs.warehouse_id AND w.status = 'active'
    WHERE ($1::int IS NULL OR ecs.warehouse_id = $1::int)
    GROUP BY ecs.container_type
  `, [warehouseId]);

  const emptyByType = {};
  emptyResult.rows.forEach(row => {
    emptyByType[row.container_type] = toNum(row.empty_stock);
  });

  return {
    products: productsResult.rows.map(row => ({ ...row, stock: toNum(row.stock) })),
    empty_containers: {
      BALON_GAS: emptyByType.BALON_GAS || 0,
      BIDON_AGUA: emptyByType.BIDON_AGUA || 0
    }
  };
};

/**
 * Guardar cuadre de inventario (aplica ajustes para las diferencias)
 */
const saveReconciliation = async (data, userId) => {
  const {
    warehouse_id,
    items,
    empty_items,
    notes
  } = data;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const results = [];
    let totalAdjustments = 0;

    // Ajustar productos llenos (por producto)
    if (items && items.length > 0) {
      for (const item of items) {
        const {
          product_id,
          stock_system,
          stock_real
        } = item;

        const stockDiff = (stock_real || 0) - (stock_system || 0);

        if (stockDiff === 0) continue;

        totalAdjustments++;

        const productQuery = await client.query(
          'SELECT id, name, code, product_type FROM products WHERE id = $1',
          [product_id]
        );
        const product = productQuery.rows[0];

        if (!product) continue;

        await client.query(`
          INSERT INTO product_warehouse_stock (product_id, warehouse_id, available_stock, minimum_stock)
          VALUES ($1, $2, 0, 5)
          ON CONFLICT (product_id, warehouse_id) DO NOTHING
        `, [product_id, warehouse_id]);

        const currentStockQuery = await client.query(`
          SELECT available_stock
          FROM product_warehouse_stock
          WHERE product_id = $1 AND warehouse_id = $2
        `, [product_id, warehouse_id]);
        const currentStock = currentStockQuery.rows[0];

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [stock_real || 0, product_id, warehouse_id]);

        await client.query(`
          UPDATE products
          SET available_stock = COALESCE((
                SELECT SUM(available_stock)
                FROM product_warehouse_stock
                WHERE product_id = $1
              ), 0),
              user_id_modification = $2,
              date_time_modification = NOW()
          WHERE id = $1
        `, [product_id, userId]);

        const newGlobalStockQuery = await client.query(
          'SELECT available_stock FROM products WHERE id = $1',
          [product_id]
        );
        const newGlobalStock = newGlobalStockQuery.rows[0].available_stock;

        const movementQuery = `
          INSERT INTO inventory_movements (
            product_id, warehouse_id, movement_type, quantity,
            quantity_full, quantity_empty, previous_stock, new_stock,
            reason, reference_document, status, user_id_register
          ) VALUES ($1, $2, 'AJUSTE', $3, $3, 0, $4, $5, $6, $7, 1, $8)
          RETURNING *
        `;

        const movement = await client.query(movementQuery, [
          product_id,
          warehouse_id,
          Math.abs(stockDiff),
          currentStock?.available_stock || 0,
          newGlobalStock,
          notes || `Cuadre de inventario - Stock: ${stockDiff >= 0 ? '+' : ''}${stockDiff}`,
          'CUADRE-INV',
          userId
        ]);

        results.push({
          type: 'product',
          product_id,
          product_name: product.name,
          product_code: product.code,
          stock_diff: stockDiff,
          movement: movement.rows[0]
        });
      }
    }

    // Ajustar vacíos (por tipo de envase)
    if (empty_items && empty_items.length > 0) {
      for (const emptyItem of empty_items) {
        const { container_type, empty_system, empty_real } = emptyItem;

        const emptyDiff = (empty_real || 0) - (empty_system || 0);

        if (emptyDiff === 0) continue;

        totalAdjustments++;

        await emptyContainerStock.adjust(container_type, warehouse_id, empty_real || 0, client);

        results.push({
          type: 'empty_container',
          container_type,
          empty_diff: emptyDiff,
          previous: empty_system || 0,
          new_value: empty_real || 0
        });
      }
    }

    await client.query('COMMIT');

    return {
      success: true,
      total_adjustments: totalAdjustments,
      adjustments: results
    };

  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener historial de cuadres de inventario
 */
const getReconciliationHistory = async (filters = {}) => {
  const {
    page = 1,
    limit = 10,
    warehouse_id,
    start_date,
    end_date
  } = filters;

  const offset = (page - 1) * limit;

  let query = `
    SELECT
      im.id,
      im.product_id,
      im.warehouse_id,
      im.quantity_full AS stock_diff,
      im.quantity_empty AS empty_diff,
      im.previous_stock,
      im.new_stock,
      im.reason,
      im.date_time_register,
      im.user_id_register,
      p.code AS product_code,
      p.name AS product_name,
      p.product_type,
      w.name AS warehouse_name,
      u.full_name AS registered_by_name
    FROM inventory_movements im
    JOIN products p ON im.product_id = p.id
    LEFT JOIN warehouses w ON im.warehouse_id = w.id
    LEFT JOIN users u ON im.user_id_register = u.id
    WHERE im.movement_type = 'AJUSTE'
      AND im.reference_document = 'CUADRE-INV'
      AND im.status = 1
      AND p.status <> 'deleted'
  `;
  const params = [];
  let paramIndex = 1;

  if (warehouse_id) {
    query += ` AND im.warehouse_id = $${paramIndex++}`;
    params.push(warehouse_id);
  }

  if (start_date) {
    // Convertir fecha local Lima a UTC (inicio del día)
    const startDateTimeUTC = toStartOfDayUTC(start_date);
    query += ` AND im.date_time_register >= $${paramIndex++}`;
    params.push(startDateTimeUTC);
  }

  if (end_date) {
    // Convertir fecha local Lima a UTC (fin del día)
    const endDateTimeUTC = toEndOfDayUTC(end_date);
    query += ` AND im.date_time_register <= $${paramIndex++}`;
    params.push(endDateTimeUTC);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY im.date_time_register DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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

/**
 * Actualizar el costo de un producto
 * Se usa cuando se recibe inventario con un costo diferente
 */
const updateProductCost = async (productId, newCost, userId) => {
  const query = `
    UPDATE products
    SET
      cost = $1,
      user_id_modification = $2,
      date_time_modification = NOW()
    WHERE id = $3
    RETURNING id, code, name, cost
  `;
  const result = await pool.query(query, [newCost, userId, productId]);
  return result.rows[0];
};

/**
 * Obtener el stock actual de un producto en un almacén específico
 * Usado para validaciones previas a operaciones
 */
const getWarehouseStock = async (productId, warehouseId) => {
  const query = `
    SELECT available_stock
    FROM product_warehouse_stock
    WHERE product_id = $1 AND warehouse_id = $2
  `;
  const result = await pool.query(query, [productId, warehouseId]);
  return result.rows[0] || { available_stock: 0 };
};

const getEmptyContainerStock = async (warehouseId = null) => {
  if (warehouseId) {
    return emptyContainerStock.getByWarehouse(warehouseId);
  }
  return emptyContainerStock.getAll();
};

module.exports = {
  getAll,
  getById,
  create,
  getByProduct,
  getSummary,
  getSupplierEmptyBalance,
  registerSupplierEmptyExchange,
  createTransfer,
  getTransfers,
  previewAdjustment,
  createGenericEmptyExit,
  getStockForReconciliation,
  getCylinderControl,
  getStockSnapshot,
  saveReconciliation,
  getReconciliationHistory,
  updateProductCost,
  getWarehouseStock,
  getEmptyContainerStock
};
