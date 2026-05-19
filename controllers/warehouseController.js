const warehouseModel = require('../models/warehouseModel');

/**
 * GET /api/warehouses
 * Obtener todos los almacenes con paginación y filtros
 */
const list = async (req, res) => {
  try {
    const { page, limit, status, name, is_main } = req.query;
    const result = await warehouseModel.getAll({
      page,
      limit,
      status,
      name,
      is_main: is_main === 'true' ? true : is_main === 'false' ? false : undefined
    });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener almacenes:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener almacenes'
    });
  }
};

/**
 * GET /api/warehouses/:id
 * Obtener almacén por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const warehouse = await warehouseModel.getById(id);

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        error: 'Almacén no encontrado'
      });
    }

    res.json({
      success: true,
      data: warehouse
    });
  } catch (error) {
    console.error('Error al obtener almacén:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener almacén'
    });
  }
};

/**
 * GET /api/warehouses/main
 * Obtener almacén principal
 */
const getMain = async (req, res) => {
  try {
    const warehouse = await warehouseModel.getMain();

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        error: 'No hay almacén principal configurado'
      });
    }

    res.json({
      success: true,
      data: warehouse
    });
  } catch (error) {
    console.error('Error al obtener almacén principal:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener almacén principal'
    });
  }
};

/**
 * POST /api/warehouses
 * Crear nuevo almacén
 */
const create = async (req, res) => {
  try {
    const { name, address, is_main, status } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        error: 'El campo "name" es requerido'
      });
    }

    const existingWarehouse = await warehouseModel.getByName(name);
    if (existingWarehouse) {
      return res.status(409).json({
        success: false,
        error: 'Ya existe un almacén con ese nombre'
      });
    }

    const warehouse = await warehouseModel.create(
      { name, address, is_main, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Almacén creado exitosamente',
      data: warehouse
    });
  } catch (error) {
    console.error('Error al crear almacén:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear almacén'
    });
  }
};

/**
 * PUT /api/warehouses/:id
 * Actualizar almacén
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, address, is_main, status } = req.body;

    const existingWarehouse = await warehouseModel.getById(id);
    if (!existingWarehouse) {
      return res.status(404).json({
        success: false,
        error: 'Almacén no encontrado'
      });
    }

    if (name && name !== existingWarehouse.name) {
      const nameExists = await warehouseModel.getByName(name);
      if (nameExists) {
        return res.status(409).json({
          success: false,
          error: 'Ya existe un almacén con ese nombre'
        });
      }
    }

    const warehouse = await warehouseModel.update(
      id,
      { name, address, is_main, status },
      req.user?.id
    );

    res.json({
      success: true,
      message: 'Almacén actualizado exitosamente',
      data: warehouse
    });
  } catch (error) {
    console.error('Error al actualizar almacén:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar almacén'
    });
  }
};

/**
 * DELETE /api/warehouses/:id
 * Eliminar almacén (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existingWarehouse = await warehouseModel.getById(id);
    if (!existingWarehouse) {
      return res.status(404).json({
        success: false,
        error: 'Almacén no encontrado'
      });
    }

    if (existingWarehouse.is_main) {
      return res.status(400).json({
        success: false,
        error: 'No se puede eliminar el almacén principal'
      });
    }

    const warehouse = await warehouseModel.remove(id, req.user?.id);

    res.json({
      success: true,
      message: 'Almacén eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar almacén:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar almacén'
    });
  }
};

/**
 * PUT /api/warehouses/:id/set-main
 * Marcar almacén como principal
 */
const setAsMain = async (req, res) => {
  try {
    const { id } = req.params;

    const existingWarehouse = await warehouseModel.getById(id);
    if (!existingWarehouse) {
      return res.status(404).json({
        success: false,
        error: 'Almacén no encontrado'
      });
    }

    if (existingWarehouse.status !== 'active') {
      return res.status(400).json({
        success: false,
        error: 'Solo se puede marcar como principal un almacén activo'
      });
    }

    const warehouse = await warehouseModel.setAsMain(id, req.user?.id);

    res.json({
      success: true,
      message: 'Almacén marcado como principal exitosamente',
      data: warehouse
    });
  } catch (error) {
    console.error('Error al marcar almacén como principal:', error);
    res.status(500).json({
      success: false,
      error: 'Error al marcar almacén como principal'
    });
  }
};

/**
 * POST /api/warehouses/stock-availability
 * Obtener disponibilidad de stock por almacén para una lista de productos
 * Body: { products: [{ product_id, quantity }] }
 */
const getStockAvailability = async (req, res) => {
  try {
    const { products } = req.body;

    if (!products || !Array.isArray(products) || products.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere un array de productos con product_id y quantity'
      });
    }

    const productIds = products.map(p => p.product_id);
    const quantities = products.map(p => p.quantity || 1);

    const result = await warehouseModel.getWarehousesWithStockForProducts(productIds, quantities);

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Error al obtener disponibilidad de stock:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener disponibilidad de stock'
    });
  }
};

/**
 * GET /api/warehouses/product/:productId/availability
 * Obtener almacenes con stock disponible para un producto específico
 * Query: quantity (opcional, default 1)
 */
const getWarehousesForProduct = async (req, res) => {
  try {
    const { productId } = req.params;
    const { quantity = 1 } = req.query;

    if (!productId) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere el ID del producto'
      });
    }

    const warehouses = await warehouseModel.getWarehousesWithStockForProduct(
      parseInt(productId),
      parseFloat(quantity) || 1
    );

    res.json({
      success: true,
      data: warehouses
    });
  } catch (error) {
    console.error('Error al obtener almacenes para producto:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener almacenes para producto'
    });
  }
};

/**
 * GET /api/warehouses/:id/products
 * Obtener stock de productos en un almacén específico
 * Query: productIds (opcional, array de IDs separados por coma)
 */
const getWarehouseProducts = async (req, res) => {
  try {
    const { id } = req.params;
    const { productIds } = req.query;

    const existingWarehouse = await warehouseModel.getById(id);
    if (!existingWarehouse) {
      return res.status(404).json({
        success: false,
        error: 'Almacén no encontrado'
      });
    }

    let productIdArray = null;
    if (productIds) {
      productIdArray = productIds.split(',').map(id => parseInt(id.trim()));
    }

    const products = await warehouseModel.getProductStockByWarehouse(
      parseInt(id),
      productIdArray
    );

    res.json({
      success: true,
      data: {
        warehouse: existingWarehouse,
        products
      }
    });
  } catch (error) {
    console.error('Error al obtener productos del almacén:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener productos del almacén'
    });
  }
};

module.exports = {
  list,
  getById,
  getMain,
  create,
  update,
  remove,
  setAsMain,
  getStockAvailability,
  getWarehousesForProduct,
  getWarehouseProducts
};
