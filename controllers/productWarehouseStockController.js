const productWarehouseStockModel = require('../models/productWarehouseStockModel');

/**
 * Listar todos los registros de stock con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, product_id, warehouse_id, status, min_stock } = req.query;

    const result = await productWarehouseStockModel.getAll({
      page,
      limit,
      product_id,
      warehouse_id,
      status,
      min_stock
    });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll productWarehouseStock:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener registros de stock'
    });
  }
};

/**
 * Obtener todos los productos de un almacén específico
 */
const getByWarehouse = async (req, res) => {
  try {
    const { warehouseId } = req.params;
    const { status, min_stock } = req.query;

    if (!warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'El ID del almacén es requerido'
      });
    }

    const stocks = await productWarehouseStockModel.getByWarehouse(warehouseId, {
      status,
      min_stock
    });

    res.json({
      success: true,
      data: stocks
    });
  } catch (error) {
    console.error('Error en getByWarehouse:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener stock del almacén'
    });
  }
};

/**
 * Obtener stock de un producto en todos los almacenes
 */
const getByProduct = async (req, res) => {
  try {
    const { productId } = req.params;
    const { status, min_stock } = req.query;

    if (!productId) {
      return res.status(400).json({
        success: false,
        error: 'El ID del producto es requerido'
      });
    }

    const stocks = await productWarehouseStockModel.getByProduct(productId, {
      status,
      min_stock
    });

    res.json({
      success: true,
      data: stocks
    });
  } catch (error) {
    console.error('Error en getByProduct:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener stock del producto'
    });
  }
};

/**
 * Obtener stock de un producto en un almacén específico
 * Si no existe registro, devuelve stock 0 (no 404)
 */
const getOne = async (req, res) => {
  try {
    const { productId, warehouseId } = req.params;

    if (!productId || !warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'Los IDs de producto y almacén son requeridos'
      });
    }

    const stock = await productWarehouseStockModel.getByProductAndWarehouse(
      productId,
      warehouseId
    );

    // Si no existe registro, devolver stock 0 (semánticamente correcto)
    if (!stock) {
      return res.json({
        success: true,
        data: {
          product_id: parseInt(productId),
          warehouse_id: parseInt(warehouseId),
          available_stock: 0,
          minimum_stock: 0
        }
      });
    }

    res.json({
      success: true,
      data: stock
    });
  } catch (error) {
    console.error('Error en getOne:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el registro de stock'
    });
  }
};

/**
 * Actualizar stock de un producto en un almacén específico
 */
const update = async (req, res) => {
  try {
    const { productId, warehouseId } = req.params;
    const { available_stock, minimum_stock, status } = req.body;

    if (!productId || !warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'Los IDs de producto y almacén son requeridos'
      });
    }

    // Validar que al menos un campo sea enviado
    if (
      available_stock === undefined &&
      minimum_stock === undefined &&
      status === undefined
    ) {
      return res.status(400).json({
        success: false,
        error: 'Debe proporcionar al menos un campo para actualizar'
      });
    }

    // Verificar si existe el registro
    const existing = await productWarehouseStockModel.getByProductAndWarehouse(
      productId,
      warehouseId
    );

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'No se encontró registro de stock para este producto y almacén'
      });
    }

    // Preparar datos para actualización
    const updateData = {
      available_stock:
        available_stock !== undefined ? available_stock : existing.available_stock,
      minimum_stock:
        minimum_stock !== undefined ? minimum_stock : existing.minimum_stock,
      status: status !== undefined ? status : existing.status
    };

    // Validar que los stocks no sean negativos
    if (updateData.available_stock < 0) {
      return res.status(400).json({
        success: false,
        error: 'Los stocks no pueden ser negativos'
      });
    }

    const updated = await productWarehouseStockModel.upsert(
      productId,
      warehouseId,
      updateData
    );

    res.json({
      success: true,
      data: updated,
      message: 'Stock actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el stock'
    });
  }
};

module.exports = {
  getAll,
  getByWarehouse,
  getByProduct,
  getOne,
  update
};
