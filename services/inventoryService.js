const pool = require('../config/db');
const emptyContainerStock = require('../models/emptyContainerStockModel');

/**
 * Asegura que exista un registro en product_warehouse_stock
 * Si no existe, lo crea con stock 0
 */
const ensureWarehouseStockExists = async (client, productId, warehouseId) => {
  const checkQuery = `
    SELECT id FROM product_warehouse_stock
    WHERE product_id = $1 AND warehouse_id = $2
  `;
  const result = await client.query(checkQuery, [productId, warehouseId]);

  if (result.rows.length === 0) {
    const insertQuery = `
      INSERT INTO product_warehouse_stock (product_id, warehouse_id, available_stock, minimum_stock)
      VALUES ($1, $2, 0, 5)
      RETURNING id
    `;
    await client.query(insertQuery, [productId, warehouseId]);
  }
};

/**
 * Sincroniza el stock global del producto sumando todos los almacenes (solo llenos)
 */
const syncGlobalStock = async (client, productId, userId) => {
  const syncQuery = `
    UPDATE products
    SET available_stock = COALESCE((
          SELECT SUM(available_stock)
          FROM product_warehouse_stock
          WHERE product_id = $1
        ), 0),
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
  `;
  await client.query(syncQuery, [productId, userId]);
};

/**
 * Obtiene el stock actual de un producto en un almacén específico (solo llenos)
 */
const getWarehouseStock = async (client, productId, warehouseId) => {
  const query = `
    SELECT available_stock
    FROM product_warehouse_stock
    WHERE product_id = $1 AND warehouse_id = $2
  `;
  const result = await client.query(query, [productId, warehouseId]);
  return result.rows[0] || { available_stock: 0 };
};

/**
 * Actualiza el stock de un producto y registra el movimiento
 * @param {Object} data - Datos del movimiento
 * @param {number} userId - ID del usuario que realiza el movimiento
 * @param {Object} externalClient - Cliente de base de datos externo (opcional, para transacciones)
 * @returns {Object} Movimiento registrado
 */
const updateStock = async (data, userId, externalClient = null) => {
  const {
    product_id,
    warehouse_id,
    movement_type,
    quantity,
    quantity_full = 0,
    quantity_empty = 0,
    empties_given = 0,
    supplier_id,
    order_id,
    purchase_id,
    reason,
    reference_document
  } = data;

  if (!warehouse_id) {
    throw new Error('El almacén es requerido para registrar movimientos de inventario');
  }

  const client = externalClient || await pool.connect();
  const shouldManageTransaction = !externalClient;

  try {
    if (shouldManageTransaction) {
      await client.query('BEGIN');
    }

    const productQuery = `
      SELECT id, product_type, available_stock
      FROM products WHERE id = $1
    `;
    const productResult = await client.query(productQuery, [product_id]);
    const product = productResult.rows[0];

    if (!product) {
      throw new Error('Producto no encontrado');
    }

    await ensureWarehouseStockExists(client, product_id, warehouse_id);

    const warehouseStock = await getWarehouseStock(client, product_id, warehouse_id);
    const previousWarehouseStock = parseFloat(warehouseStock.available_stock) || 0;

    let newWarehouseStock;
    const isEnvase = ['BALON_GAS', 'BIDON_AGUA'].includes(product.product_type);

    if (isEnvase) {
      if (movement_type === 'ENTRADA') {
        newWarehouseStock = previousWarehouseStock + quantity_full;

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = available_stock + $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [quantity_full, product_id, warehouse_id]);

        // Manejar vacíos en empty_container_stock
        if (quantity_empty > 0) {
          await emptyContainerStock.increment(product.product_type, warehouse_id, quantity_empty, client);
        }
        if (empties_given > 0) {
          await emptyContainerStock.decrement(product.product_type, warehouse_id, empties_given, client);
        }

      } else if (movement_type === 'SALIDA') {
        newWarehouseStock = previousWarehouseStock - quantity_full;

        if (newWarehouseStock < 0) {
          throw new Error(`Stock insuficiente en este almacén. Disponible: ${previousWarehouseStock}, Solicitado: ${quantity_full}`);
        }

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = available_stock - $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [quantity_full, product_id, warehouse_id]);

        if (quantity_empty > 0) {
          await emptyContainerStock.increment(product.product_type, warehouse_id, quantity_empty, client);
        }

      } else if (movement_type === 'AJUSTE') {
        newWarehouseStock = quantity_full;

        await client.query(`
          UPDATE product_warehouse_stock
          SET available_stock = $1, updated_at = NOW()
          WHERE product_id = $2 AND warehouse_id = $3
        `, [quantity_full, product_id, warehouse_id]);
      }

    } else {
      const qty = parseFloat(quantity) || quantity_full || 0;

      if (movement_type === 'ENTRADA') {
        newWarehouseStock = previousWarehouseStock + qty;
      } else if (movement_type === 'SALIDA') {
        newWarehouseStock = previousWarehouseStock - qty;

        if (newWarehouseStock < 0) {
          throw new Error(`Stock insuficiente en este almacén. Disponible: ${previousWarehouseStock}, Solicitado: ${qty}`);
        }
      } else if (movement_type === 'AJUSTE') {
        newWarehouseStock = qty;
      }

      await client.query(`
        UPDATE product_warehouse_stock
        SET available_stock = $1, updated_at = NOW()
        WHERE product_id = $2 AND warehouse_id = $3
      `, [newWarehouseStock, product_id, warehouse_id]);
    }

    await syncGlobalStock(client, product_id, userId);

    const globalStockResult = await client.query(
      'SELECT available_stock FROM products WHERE id = $1',
      [product_id]
    );
    const newGlobalStock = globalStockResult.rows[0].available_stock;

    const movementQuery = `
      INSERT INTO inventory_movements (
        product_id, warehouse_id, movement_type, quantity,
        quantity_full, quantity_empty, previous_stock, new_stock,
        supplier_id, order_id, reason, reference_document,
        status, user_id_register, empties_given, purchase_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, $13, $14, $15)
      RETURNING *
    `;
    const movementResult = await client.query(movementQuery, [
      product_id,
      warehouse_id,
      movement_type,
      quantity || (quantity_full + quantity_empty),
      quantity_full,
      quantity_empty,
      product.available_stock,
      newGlobalStock,
      supplier_id || null,
      order_id || null,
      reason || null,
      reference_document || null,
      userId,
      // Vacíos entregados al proveedor (solo aplica a entradas de envases)
      isEnvase && movement_type === 'ENTRADA' ? (parseInt(empties_given, 10) || 0) : 0,
      purchase_id || null
    ]);

    if (shouldManageTransaction) {
      await client.query('COMMIT');
    }

    return movementResult.rows[0];

  } catch (error) {
    if (shouldManageTransaction) {
      await client.query('ROLLBACK');
    }
    throw error;
  } finally {
    if (shouldManageTransaction && client) {
      client.release();
    }
  }
};

module.exports = {
  updateStock,
  ensureWarehouseStockExists,
  syncGlobalStock,
  getWarehouseStock
};
