const inventoryModel = require('../models/inventoryModel');
const emptyContainerStockModel = require('../models/emptyContainerStockModel');

/**
 * Listar todos los movimientos de inventario
 */
const getAll = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      product_id: req.query.product_id,
      warehouse_id: req.query.warehouse_id,
      movement_type: req.query.movement_type,
      supplier_id: req.query.supplier_id,
      order_id: req.query.order_id,
      start_date: req.query.start_date,
      end_date: req.query.end_date
    };

    const result = await inventoryModel.getAll(filters);

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll inventory movements:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los movimientos de inventario'
    });
  }
};

/**
 * Obtener movimiento por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const movement = await inventoryModel.getById(id);

    if (!movement) {
      return res.status(404).json({
        success: false,
        error: 'Movimiento no encontrado'
      });
    }

    res.json({
      success: true,
      data: movement
    });
  } catch (error) {
    console.error('Error en getById inventory movement:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el movimiento'
    });
  }
};

/**
 * Registrar entrada de inventario (soporta múltiples productos)
 */
const createEntry = async (req, res) => {
  try {
    const {
      // Nuevo formato con múltiples productos
      items,
      supplier_id,
      reason,
      reference_document,
      // Formato legacy (un solo producto)
      product_id,
      warehouse_id,
      quantity,
      quantity_full,
      quantity_empty,
      empties_given_to_supplier,
      empties_received_from_supplier
    } = req.body;

    const userId = req.user?.id || null;
    const results = [];

    // Si viene con el nuevo formato (items array)
    if (items && Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        if (!item.product_id) {
          continue;
        }
        if (!item.quantity && !item.quantity_full) {
          continue;
        }

        // Actualizar costo del producto si se proporciona un nuevo costo
        if (item.new_cost !== undefined && item.new_cost !== null && item.new_cost !== '') {
          const newCost = parseFloat(item.new_cost);
          if (!isNaN(newCost) && newCost >= 0) {
            await inventoryModel.updateProductCost(item.product_id, newCost, userId);
          }
        }

        const movement = await inventoryModel.create({
          product_id: item.product_id,
          warehouse_id: item.warehouse_id || warehouse_id || null,
          movement_type: 'ENTRADA',
          quantity: item.quantity || 0,
          quantity_full: item.quantity_full || 0,
          quantity_empty: item.quantity_empty || 0,
          empties_given: item.empties_given || 0,
          supplier_id,
          reason,
          reference_document
        }, userId);

        let emptyExchangeResult = null;
        // Registrar intercambio simplificado: llenos recibidos vs vacíos entregados
        const quantityFull = item.quantity_full || 0;
        const emptiesGiven = item.empties_given || 0;

        if (supplier_id && (quantityFull > 0 || emptiesGiven > 0)) {
          emptyExchangeResult = await inventoryModel.registerSupplierEmptyExchange({
            supplier_id,
            product_id: item.product_id,
            quantity_full: quantityFull,
            empties_given: emptiesGiven,
            inventory_movement_id: movement.id,
            notes: reason
          }, userId);
        }

        results.push({
          movement,
          empty_exchange: emptyExchangeResult
        });
      }

      if (results.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No se encontraron productos válidos para registrar'
        });
      }

      res.status(201).json({
        success: true,
        data: results,
        message: `Se registraron ${results.length} entradas de inventario exitosamente`
      });
    } else {
      // Formato legacy (un solo producto)
      if (!product_id) {
        return res.status(400).json({
          success: false,
          error: 'El ID del producto es requerido'
        });
      }

      if (!quantity && !quantity_full) {
        return res.status(400).json({
          success: false,
          error: 'La cantidad es requerida'
        });
      }

      const movement = await inventoryModel.create({
        product_id,
        warehouse_id,
        movement_type: 'ENTRADA',
        quantity,
        quantity_full,
        quantity_empty,
        supplier_id,
        reason,
        reference_document
      }, userId);

      let emptyExchangeResult = null;
      const qtyFull = quantity_full || 0;
      const emptiesGvn = empties_given_to_supplier || 0;

      if (supplier_id && (qtyFull > 0 || emptiesGvn > 0)) {
        emptyExchangeResult = await inventoryModel.registerSupplierEmptyExchange({
          supplier_id,
          product_id,
          quantity_full: qtyFull,
          empties_given: emptiesGvn,
          inventory_movement_id: movement.id,
          notes: reason
        }, userId);
      }

      res.status(201).json({
        success: true,
        data: movement,
        empty_exchange: emptyExchangeResult,
        message: 'Entrada de inventario registrada exitosamente'
      });
    }
  } catch (error) {
    console.error('Error en createEntry:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al registrar la entrada de inventario'
    });
  }
};

/**
 * Obtener saldo de vacíos pendientes con un proveedor por TIPO de producto
 * Los balones de gas se agrupan juntos, los bidones de agua se agrupan juntos
 */
const getSupplierEmptyBalance = async (req, res) => {
  try {
    const { supplierId } = req.params;
    const { product_type } = req.query;

    if (!supplierId) {
      return res.status(400).json({
        success: false,
        error: 'El ID del proveedor es requerido'
      });
    }

    const balance = await inventoryModel.getSupplierEmptyBalance(
      supplierId,
      product_type || null
    );

    res.json({
      success: true,
      data: balance
    });
  } catch (error) {
    console.error('Error en getSupplierEmptyBalance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el saldo de vacíos con el proveedor'
    });
  }
};

/**
 * Registrar salida de inventario (soporta múltiples productos y vacíos genéricos)
 */
const createExit = async (req, res) => {
  try {
    const {
      items,
      warehouse_id,
      order_id,
      reason,
      reference_document,
      // Vacíos genéricos por tipo
      vacios_balones,
      vacios_bidones,
      // Formato legacy
      product_id,
      quantity,
      quantity_full,
      quantity_empty
    } = req.body;

    const userId = req.user?.id || null;
    const results = [];

    // Procesar items de productos llenos
    if (items && Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        if (!item.product_id) {
          continue;
        }
        // Verificar si hay cantidad valida
        const hasQuantity = item.quantity > 0;
        const hasQuantityFull = item.quantity_full > 0;

        if (!hasQuantity && !hasQuantityFull) {
          continue;
        }

        const movement = await inventoryModel.create({
          product_id: item.product_id,
          warehouse_id: item.warehouse_id || warehouse_id || null,
          movement_type: 'SALIDA',
          quantity: item.quantity || 0,
          quantity_full: item.quantity_full || 0,
          quantity_empty: 0, // Solo llenos, no vacíos
          order_id,
          reason,
          reference_document
        }, userId);

        results.push(movement);
      }
    }

    // Procesar vacíos genéricos de balones
    if (vacios_balones && vacios_balones > 0 && warehouse_id) {
      const vaciosResult = await inventoryModel.createGenericEmptyExit({
        warehouse_id: parseInt(warehouse_id),
        product_type: 'BALON_GAS',
        quantity_empty: vacios_balones,
        reason: reason || 'Salida de balones vacíos',
        reference_document
      }, userId);
      results.push(...vaciosResult);
    }

    // Procesar vacíos genéricos de bidones
    if (vacios_bidones && vacios_bidones > 0 && warehouse_id) {
      const vaciosResult = await inventoryModel.createGenericEmptyExit({
        warehouse_id: parseInt(warehouse_id),
        product_type: 'BIDON_AGUA',
        quantity_empty: vacios_bidones,
        reason: reason || 'Salida de bidones vacíos',
        reference_document
      }, userId);
      results.push(...vaciosResult);
    }

    // Formato legacy (un solo producto)
    if (!items?.length && !vacios_balones && !vacios_bidones && product_id) {
      if (!quantity && !quantity_full) {
        return res.status(400).json({
          success: false,
          error: 'La cantidad es requerida'
        });
      }

      const movement = await inventoryModel.create({
        product_id,
        warehouse_id,
        movement_type: 'SALIDA',
        quantity,
        quantity_full,
        quantity_empty,
        order_id,
        reason,
        reference_document
      }, userId);

      return res.status(201).json({
        success: true,
        data: movement,
        message: 'Salida de inventario registrada exitosamente'
      });
    }

    if (results.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No se encontraron productos válidos para registrar'
      });
    }

    res.status(201).json({
      success: true,
      data: results,
      message: `Se registraron ${results.length} salidas de inventario exitosamente`
    });
  } catch (error) {
    console.error('Error en createExit:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al registrar la salida de inventario'
    });
  }
};

/**
 * Registrar ajuste de inventario (soporta múltiples productos)
 */
const createAdjustment = async (req, res) => {
  try {
    const {
      items,
      warehouse_id,
      reason,
      reference_document,
      // Formato legacy
      product_id,
      quantity,
      quantity_full,
      quantity_empty
    } = req.body;

    if (!reason) {
      return res.status(400).json({
        success: false,
        error: 'El motivo del ajuste es requerido'
      });
    }

    const userId = req.user?.id || null;
    const results = [];

    // Si viene con el nuevo formato (items array)
    if (items && Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        if (!item.product_id) continue;
        if (item.quantity === undefined && item.quantity_full === undefined) continue;

        const movement = await inventoryModel.create({
          product_id: item.product_id,
          warehouse_id: item.warehouse_id || warehouse_id || null,
          movement_type: 'AJUSTE',
          quantity: item.quantity || 0,
          quantity_full: item.quantity_full || 0,
          quantity_empty: item.quantity_empty || 0,
          reason,
          reference_document
        }, userId);

        results.push(movement);
      }

      if (results.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No se encontraron productos válidos para registrar'
        });
      }

      res.status(201).json({
        success: true,
        data: results,
        message: `Se registraron ${results.length} ajustes de inventario exitosamente`
      });
    } else {
      // Formato legacy (un solo producto)
      if (!product_id) {
        return res.status(400).json({
          success: false,
          error: 'El ID del producto es requerido'
        });
      }

      if (quantity === undefined && quantity_full === undefined) {
        return res.status(400).json({
          success: false,
          error: 'La cantidad es requerida'
        });
      }

      const movement = await inventoryModel.create({
        product_id,
        warehouse_id,
        movement_type: 'AJUSTE',
        quantity,
        quantity_full,
        quantity_empty,
        reason,
        reference_document
      }, userId);

      res.status(201).json({
        success: true,
        data: movement,
        message: 'Ajuste de inventario registrado exitosamente'
      });
    }
  } catch (error) {
    console.error('Error en createAdjustment:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al registrar el ajuste de inventario'
    });
  }
};

/**
 * Obtener movimientos por producto
 */
const getByProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const { limit } = req.query;

    const movements = await inventoryModel.getByProduct(id, limit);

    res.json({
      success: true,
      data: movements
    });
  } catch (error) {
    console.error('Error en getByProduct:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los movimientos del producto'
    });
  }
};

/**
 * Obtener resumen de inventario
 */
const getSummary = async (req, res) => {
  try {
    const summary = await inventoryModel.getSummary();

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    console.error('Error en getSummary:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el resumen de inventario'
    });
  }
};

/**
 * Transferir productos entre almacenes
 */
const createTransfer = async (req, res) => {
  try {
    const {
      items,
      empty_items,
      source_warehouse_id,
      destination_warehouse_id,
      reason,
      reference_document
    } = req.body;

    const hasItems = items && Array.isArray(items) && items.length > 0;
    const hasEmptyItems = empty_items && Array.isArray(empty_items) && empty_items.length > 0;

    if (!hasItems && !hasEmptyItems) {
      return res.status(400).json({
        success: false,
        error: 'Debe proporcionar al menos un producto o tipo de envase vacío para transferir'
      });
    }

    if (!source_warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén de origen es requerido'
      });
    }

    if (!destination_warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén de destino es requerido'
      });
    }

    if (source_warehouse_id === destination_warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén de origen y destino no pueden ser el mismo'
      });
    }

    if (hasItems) {
      for (const item of items) {
        if (!item.product_id) {
          return res.status(400).json({
            success: false,
            error: 'Cada producto debe tener un ID válido'
          });
        }

        if (!item.quantity_full || item.quantity_full <= 0) {
          return res.status(400).json({
            success: false,
            error: 'Cada producto debe tener una cantidad mayor a 0'
          });
        }
      }
    }

    if (hasEmptyItems) {
      for (const emptyItem of empty_items) {
        if (!['BALON_GAS', 'BIDON_AGUA'].includes(emptyItem.container_type)) {
          return res.status(400).json({
            success: false,
            error: 'Tipo de envase inválido. Valores permitidos: BALON_GAS, BIDON_AGUA'
          });
        }
        if (!emptyItem.quantity || emptyItem.quantity <= 0) {
          return res.status(400).json({
            success: false,
            error: 'La cantidad de vacíos debe ser mayor a 0'
          });
        }
      }
    }

    const userId = req.user?.id || null;

    const transferResults = await inventoryModel.createTransfer({
      items: items || [],
      empty_items: empty_items || [],
      source_warehouse_id,
      destination_warehouse_id,
      reason,
      reference_document
    }, userId);

    res.status(201).json({
      success: true,
      data: transferResults,
      message: `Se transfirieron ${transferResults.length} items exitosamente`
    });
  } catch (error) {
    console.error('Error en createTransfer:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al realizar la transferencia'
    });
  }
};

/**
 * Obtener historial de transferencias
 */
const getTransfers = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      product_id: req.query.product_id,
      source_warehouse_id: req.query.source_warehouse_id,
      destination_warehouse_id: req.query.destination_warehouse_id,
      start_date: req.query.start_date,
      end_date: req.query.end_date
    };

    const result = await inventoryModel.getTransfers(filters);

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getTransfers:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el historial de transferencias'
    });
  }
};

/**
 * Preview de ajuste de inventario (muestra diferencias sin aplicar cambios)
 */
const previewAdjustment = async (req, res) => {
  try {
    const { warehouse_id, items } = req.body;

    if (!warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén es requerido'
      });
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Debe proporcionar al menos un producto para el preview'
      });
    }

    // Validar que cada item tenga product_id
    for (const item of items) {
      if (!item.product_id) {
        return res.status(400).json({
          success: false,
          error: 'Cada producto debe tener un ID válido'
        });
      }
    }

    const preview = await inventoryModel.previewAdjustment(warehouse_id, items);

    res.json({
      success: true,
      data: preview
    });
  } catch (error) {
    console.error('Error en previewAdjustment:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al generar el preview de ajuste'
    });
  }
};

/**
 * Obtener stock de productos para cuadre de inventario
 */
const getStockForReconciliation = async (req, res) => {
  try {
    const { warehouseId } = req.params;

    if (!warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'El ID del almacén es requerido'
      });
    }

    const stock = await inventoryModel.getStockForReconciliation(warehouseId);

    res.json({
      success: true,
      data: stock
    });
  } catch (error) {
    console.error('Error en getStockForReconciliation:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el stock para cuadre'
    });
  }
};

/**
 * Control de balones (llenos por marca, vacíos, préstamos y total en control)
 * GET /api/inventory/cylinder-control?warehouse_id=X  (sin warehouse_id = todos)
 */
const getCylinderControl = async (req, res) => {
  try {
    const rawWarehouse = req.query.warehouse_id;
    let warehouseId = null;

    if (rawWarehouse !== undefined && rawWarehouse !== '') {
      warehouseId = parseInt(rawWarehouse, 10);
      if (!Number.isInteger(warehouseId) || warehouseId <= 0) {
        return res.status(400).json({
          success: false,
          error: 'El ID del almacén no es válido'
        });
      }
    }

    const data = await inventoryModel.getCylinderControl(warehouseId);

    res.json({
      success: true,
      data
    });
  } catch (error) {
    console.error('Error en getCylinderControl:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el control de balones'
    });
  }
};

/**
 * Guardar cuadre de inventario
 */
const saveReconciliation = async (req, res) => {
  try {
    const { warehouse_id, items, notes } = req.body;

    if (!warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén es requerido'
      });
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Debe proporcionar al menos un producto para el cuadre'
      });
    }

    const userId = req.user?.id || null;

    const result = await inventoryModel.saveReconciliation({
      warehouse_id,
      items,
      notes
    }, userId);

    res.status(201).json({
      success: true,
      data: result,
      message: `Se aplicaron ${result.total_adjustments} ajustes de cuadre exitosamente`
    });
  } catch (error) {
    console.error('Error en saveReconciliation:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al guardar el cuadre de inventario'
    });
  }
};

/**
 * Obtener historial de cuadres de inventario
 */
const getReconciliationHistory = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      warehouse_id: req.query.warehouse_id,
      start_date: req.query.start_date,
      end_date: req.query.end_date
    };

    const result = await inventoryModel.getReconciliationHistory(filters);

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getReconciliationHistory:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el historial de cuadres'
    });
  }
};

const adjustEmptyContainerStock = async (req, res) => {
  try {
    const { container_type, warehouse_id, quantity, operation, reason } = req.body;

    if (!container_type || !['BALON_GAS', 'BIDON_AGUA'].includes(container_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de envase inválido. Debe ser BALON_GAS o BIDON_AGUA'
      });
    }

    if (!warehouse_id) {
      return res.status(400).json({
        success: false,
        error: 'El almacén es requerido'
      });
    }

    const qty = parseInt(quantity);
    if (!qty || qty <= 0) {
      return res.status(400).json({
        success: false,
        error: 'La cantidad debe ser mayor a 0'
      });
    }

    const op = operation || 'increment';

    if (op === 'increment') {
      await emptyContainerStockModel.increment(container_type, parseInt(warehouse_id), qty);
    } else if (op === 'decrement') {
      await emptyContainerStockModel.decrement(container_type, parseInt(warehouse_id), qty);
    } else {
      return res.status(400).json({
        success: false,
        error: 'Operación inválida. Debe ser increment o decrement'
      });
    }

    const updatedStock = await inventoryModel.getEmptyContainerStock(parseInt(warehouse_id));

    res.json({
      success: true,
      message: `Stock de envases vacíos ${op === 'increment' ? 'incrementado' : 'decrementado'} correctamente`,
      data: updatedStock
    });
  } catch (error) {
    console.error('Error en adjustEmptyContainerStock:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al ajustar el stock de envases vacíos'
    });
  }
};

const getEmptyContainerStock = async (req, res) => {
  try {
    const { warehouseId } = req.params;

    const stock = await inventoryModel.getEmptyContainerStock(
      warehouseId ? parseInt(warehouseId) : null
    );

    res.json({
      success: true,
      data: stock
    });
  } catch (error) {
    console.error('Error en getEmptyContainerStock:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el stock de envases vacíos'
    });
  }
};

module.exports = {
  getAll,
  getById,
  createEntry,
  createExit,
  createAdjustment,
  getByProduct,
  getSummary,
  getSupplierEmptyBalance,
  createTransfer,
  getTransfers,
  previewAdjustment,
  getStockForReconciliation,
  getCylinderControl,
  saveReconciliation,
  getReconciliationHistory,
  getEmptyContainerStock,
  adjustEmptyContainerStock
};
