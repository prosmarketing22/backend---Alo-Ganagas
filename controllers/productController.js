const productModel = require('../models/productModel');
const productWarehouseStockModel = require('../models/productWarehouseStockModel');
const path = require('path');
const s3Service = require('../services/s3Service');
const { PRODUCT_TYPES, isValidProductType, isUnitProductType } = require('../utils/productTypes');

/**
 * Listar productos con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, product_type, balloon_type, brand_id, warehouse_id, status, search } = req.query;
    const result = await productModel.getAll({
      page,
      limit,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      status,
      search
    });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll products:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los productos'
    });
  }
};

/**
 * Listar productos activos (para selects)
 */
const list = async (req, res) => {
  try {
    const { product_type, balloon_type, brand_id, warehouse_id } = req.query;
    const result = await productModel.getAll({
      page: 1,
      limit: 1000,
      status: 'active',
      product_type,
      balloon_type,
      brand_id,
      warehouse_id
    });

    res.json({
      success: true,
      data: result.data
    });
  } catch (error) {
    console.error('Error en list products:', error);
    res.status(500).json({
      success: false,
      error: 'Error al listar productos activos'
    });
  }
};

/**
 * Obtener resumen de stock (con filtros opcionales)
 */
const getStockSummary = async (req, res) => {
  try {
    const { product_type, warehouse_id, status, search } = req.query;
    const summary = await productModel.getStockSummary({
      product_type,
      warehouse_id,
      status,
      search
    });

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    console.error('Error en getStockSummary:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el resumen de stock'
    });
  }
};

/**
 * Obtener productos con stock bajo
 */
const getLowStock = async (req, res) => {
  try {
    const products = await productModel.getLowStock();

    res.json({
      success: true,
      data: products
    });
  } catch (error) {
    console.error('Error en getLowStock:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener productos con stock bajo'
    });
  }
};

/**
 * Obtener producto por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const product = await productModel.getById(id);

    if (!product) {
      return res.status(404).json({
        success: false,
        error: 'Producto no encontrado'
      });
    }

    res.json({
      success: true,
      data: product
    });
  } catch (error) {
    console.error('Error en getById product:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el producto'
    });
  }
};

/**
 * Subir imagen de producto a S3 y retornar la key
 */
const uploadProductImage = async (file) => {
  const timestamp = Date.now();
  const ext = path.extname(file.originalname);
  const baseName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `product_${timestamp}_${baseName}${ext}`;
  const key = `product_images/${filename}`;
  await s3Service.uploadFile(key, file.buffer, file.mimetype);
  return key; // "product_images/product_123_name.jpg"
};

/**
 * Crear producto
 */
const create = async (req, res) => {
  try {
    const {
      code,
      name,
      description,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      unit_id,
      capacity,
      sale_price,
      cost,
      container_price,
      available_stock,
      minimum_stock,
      puntos_cliente,
      is_exchangeable,
      status
    } = req.body;

    // Validaciones requeridas
    if (!code) {
      return res.status(400).json({
        success: false,
        error: 'El código es requerido'
      });
    }

    if (!name) {
      return res.status(400).json({
        success: false,
        error: 'El nombre es requerido'
      });
    }

    if (!product_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de producto es requerido'
      });
    }

    if (!isValidProductType(product_type)) {
      return res.status(400).json({
        success: false,
        error: `Tipo de producto inválido. Valores permitidos: ${PRODUCT_TYPES.join(', ')}`
      });
    }

    if (sale_price === undefined || sale_price === null) {
      return res.status(400).json({
        success: false,
        error: 'El precio de venta es requerido'
      });
    }

    if (!brand_id) {
      return res.status(400).json({
        success: false,
        error: 'La marca es requerida'
      });
    }

    // Validación específica para BALON_GAS
    if (product_type === 'BALON_GAS' && balloon_type) {
      const validBalloonTypes = ['NORMAL', 'PREMIUM'];
      if (!validBalloonTypes.includes(balloon_type)) {
        return res.status(400).json({
          success: false,
          error: 'Tipo de balón inválido. Valores permitidos: NORMAL, PREMIUM'
        });
      }
    }

    // Validación: balloon_type solo aplica para BALON_GAS
    if (product_type !== 'BALON_GAS' && balloon_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de balón solo aplica para productos tipo BALON_GAS'
      });
    }

    // Verificar si ya existe un producto con el mismo código
    const existing = await productModel.getByCode(code);
    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Ya existe un producto con ese código'
      });
    }

    // Verificar si ya existe un producto con el mismo nombre (case-insensitive)
    const existingByName = await productModel.getByName(name);
    if (existingByName) {
      return res.status(400).json({
        success: false,
        error: `Ya existe un producto con ese nombre (código: ${existingByName.code}). Use un nombre distinto o reactive el existente.`
      });
    }

    // Manejar imagen si se subió
    let image_path = null;
    if (req.file) {
      image_path = await uploadProductImage(req.file);
    }

    const userId = req.user?.id || null;
    const product = await productModel.create({
      code,
      name,
      description,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      unit_id: isUnitProductType(product_type) ? unit_id : null,
      capacity,
      sale_price,
      cost,
      container_price,
      available_stock,
      minimum_stock,
      puntos_cliente,
      is_exchangeable,
      status,
      image_path
    }, userId);

    // Crear registro en product_warehouse_stock si se asignó un almacén
    if (warehouse_id && product.id) {
      await productWarehouseStockModel.upsert(product.id, warehouse_id, {
        available_stock: available_stock || 0,
        minimum_stock: minimum_stock || 5,
        status: status || 'active'
      });
    }

    res.status(201).json({
      success: true,
      data: product,
      message: 'Producto creado exitosamente'
    });
  } catch (error) {
    console.error('Error en create product:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear el producto'
    });
  }
};

/**
 * Actualizar producto
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      code,
      name,
      description,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      unit_id,
      capacity,
      sale_price,
      cost,
      container_price,
      minimum_stock,
      puntos_cliente,
      is_exchangeable,
      status
    } = req.body; // available_stock se ignora: el stock cambia solo con movimientos de inventario

    const existing = await productModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Producto no encontrado'
      });
    }

    // Validaciones si se están actualizando campos críticos
    if (product_type !== undefined) {
      if (!isValidProductType(product_type)) {
        return res.status(400).json({
          success: false,
          error: 'Tipo de producto inválido'
        });
      }
    }

    if (balloon_type !== undefined && balloon_type !== null) {
      const validBalloonTypes = ['NORMAL', 'PREMIUM'];
      if (!validBalloonTypes.includes(balloon_type)) {
        return res.status(400).json({
          success: false,
          error: 'Tipo de balón inválido'
        });
      }
    }

    // Validación: balloon_type solo aplica para BALON_GAS
    const finalProductType = product_type !== undefined ? product_type : existing.product_type;
    if (finalProductType !== 'BALON_GAS' && balloon_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de balón solo aplica para productos tipo BALON_GAS'
      });
    }

    // Verificar código duplicado
    if (code && code !== existing.code) {
      const duplicate = await productModel.getByCode(code);
      if (duplicate) {
        return res.status(400).json({
          success: false,
          error: 'Ya existe un producto con ese código'
        });
      }
    }

    // Verificar nombre duplicado (case-insensitive, excluye el mismo id)
    if (name && name.trim().toLowerCase() !== (existing.name || '').trim().toLowerCase()) {
      const duplicateName = await productModel.getByName(name, id);
      if (duplicateName) {
        return res.status(400).json({
          success: false,
          error: `Ya existe otro producto con ese nombre (código: ${duplicateName.code}).`
        });
      }
    }

    // Manejar imagen si se subió una nueva
    let image_path = undefined; // undefined = no actualizar
    if (req.file) {
      image_path = await uploadProductImage(req.file);

      // Eliminar imagen anterior de S3 si existe
      if (existing.image_path) {
        const oldKey = s3Service.pathToKey(existing.image_path);
        if (oldKey) await s3Service.deleteFile(oldKey);
      }
    }

    const userId = req.user?.id || null;
    const product = await productModel.update(id, {
      code,
      name,
      description,
      product_type,
      balloon_type,
      brand_id,
      warehouse_id,
      unit_id: isUnitProductType(finalProductType) ? unit_id : null,
      capacity,
      sale_price,
      cost,
      container_price,
      // El stock NO se edita aquí: products.available_stock es la suma de los almacenes y
      // solo cambia con movimientos de inventario (entrada, salida, ajuste, transferencia).
      // Antes se reescribía el almacén asignado con el stock global y se inflaba el total.
      minimum_stock,
      puntos_cliente,
      is_exchangeable,
      status,
      image_path
    }, userId);

    // Reflejar mínimo y estado en product_warehouse_stock, sin tocar cantidades
    const finalWarehouseId = warehouse_id !== undefined ? warehouse_id : existing.warehouse_id;
    if (product.id) {
      const finalStatus = status !== undefined ? status : existing.status;
      await productWarehouseStockModel.syncProductSettings(product.id, finalWarehouseId || null, {
        minimum_stock: minimum_stock !== undefined ? minimum_stock : existing.minimum_stock,
        status: finalStatus,
        applyStatusToAll: status !== undefined && status !== existing.status
      });
    }

    res.json({
      success: true,
      data: product,
      message: 'Producto actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update product:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el producto'
    });
  }
};

/**
 * Eliminar producto (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await productModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Producto no encontrado'
      });
    }

    const userId = req.user?.id || null;
    await productModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Producto eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error en remove product:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar el producto'
    });
  }
};

/**
 * Obtener stock por almacen especifico
 */
const getStockByWarehouse = async (req, res) => {
  try {
    const { warehouseId } = req.params;

    if (!warehouseId) {
      return res.status(400).json({
        success: false,
        error: 'El ID del almacen es requerido'
      });
    }

    const stock = await productModel.getStockByWarehouse(warehouseId);

    res.json({
      success: true,
      data: stock
    });
  } catch (error) {
    console.error('Error en getStockByWarehouse:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el stock del almacen'
    });
  }
};

module.exports = {
  getAll,
  list,
  getById,
  create,
  update,
  remove,
  getStockSummary,
  getLowStock,
  getStockByWarehouse
};
