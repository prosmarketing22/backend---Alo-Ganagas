const specialPriceModel = require('../models/specialPriceModel');
const customerModel = require('../models/customerModel');

/**
 * Obtener precios especiales de un cliente
 */
const getByCustomerId = async (req, res) => {
  try {
    const { id } = req.params;

    const customer = await customerModel.getById(id);
    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    const prices = await specialPriceModel.getByCustomerId(id);

    res.json({
      success: true,
      data: prices,
      count: prices.length
    });
  } catch (error) {
    console.error('Error en getByCustomerId special prices:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los precios especiales'
    });
  }
};

/**
 * Obtener precio especial por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const price = await specialPriceModel.getById(id);

    if (!price) {
      return res.status(404).json({
        success: false,
        error: 'Precio especial no encontrado'
      });
    }

    res.json({
      success: true,
      data: price
    });
  } catch (error) {
    console.error('Error en getById special price:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el precio especial'
    });
  }
};

/**
 * Crear precio especial para un cliente
 */
const create = async (req, res) => {
  try {
    const { id: customer_id } = req.params;
    const { product_id, price, special_points } = req.body;

    // Validaciones
    if (!product_id) {
      return res.status(400).json({
        success: false,
        error: 'El producto es requerido'
      });
    }

    if (price === undefined || price === null) {
      return res.status(400).json({
        success: false,
        error: 'El precio es requerido'
      });
    }

    if (price < 0) {
      return res.status(400).json({
        success: false,
        error: 'El precio no puede ser negativo'
      });
    }

    if (special_points !== undefined && special_points !== null && special_points < 0) {
      return res.status(400).json({
        success: false,
        error: 'Los puntos especiales no pueden ser negativos'
      });
    }

    // Verificar que el cliente existe
    const customer = await customerModel.getById(customer_id);
    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    // Verificar si ya existe precio especial para este producto
    const existing = await specialPriceModel.getByCustomerAndProduct(customer_id, product_id);
    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Ya existe un precio especial para este producto. Use PUT para actualizarlo.'
      });
    }

    const userId = req.user?.id || null;
    const specialPrice = await specialPriceModel.create({
      customer_id,
      product_id,
      price,
      special_points: special_points !== undefined ? special_points : null
    }, userId);

    res.status(201).json({
      success: true,
      data: specialPrice,
      message: 'Precio especial creado exitosamente'
    });
  } catch (error) {
    console.error('Error en create special price:', error);
    if (error.code === '23505') {
      return res.status(400).json({
        success: false,
        error: 'Ya existe un precio especial para este cliente y producto'
      });
    }
    res.status(500).json({
      success: false,
      error: 'Error al crear el precio especial'
    });
  }
};

/**
 * Actualizar precio especial
 */
const update = async (req, res) => {
  try {
    const { priceId } = req.params;
    const id = parseInt(priceId, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({
        success: false,
        error: 'ID de precio especial invalido'
      });
    }

    const { price: rawPrice, special_points: rawSpecialPoints, status } = req.body;

    const existing = await specialPriceModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Precio especial no encontrado'
      });
    }

    let price;
    if (rawPrice !== undefined) {
      price = Number(rawPrice);
      if (Number.isNaN(price) || price < 0) {
        return res.status(400).json({
          success: false,
          error: 'El precio debe ser un numero mayor o igual a 0'
        });
      }
    }

    let special_points;
    if (rawSpecialPoints !== undefined) {
      if (rawSpecialPoints === null || rawSpecialPoints === '') {
        special_points = null;
      } else {
        special_points = Number(rawSpecialPoints);
        if (Number.isNaN(special_points) || special_points < 0) {
          return res.status(400).json({
            success: false,
            error: 'Los puntos especiales deben ser un numero mayor o igual a 0'
          });
        }
      }
    }

    const userId = req.user?.id || null;
    const specialPrice = await specialPriceModel.update(id, { price, special_points, status }, userId);

    res.json({
      success: true,
      data: specialPrice,
      message: 'Precio especial actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update special price:', {
      message: error.message,
      code: error.code,
      detail: error.detail,
      constraint: error.constraint,
      stack: error.stack
    });
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el precio especial',
      detail: error.message,
      code: error.code
    });
  }
};

/**
 * Eliminar precio especial
 */
const remove = async (req, res) => {
  try {
    const { priceId } = req.params;
    const id = priceId;

    const existing = await specialPriceModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Precio especial no encontrado'
      });
    }

    const userId = req.user?.id || null;
    await specialPriceModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Precio especial eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error en remove special price:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar el precio especial'
    });
  }
};

/**
 * Crear o actualizar precio especial (upsert)
 */
const upsert = async (req, res) => {
  try {
    const customer_id = parseInt(req.params.id, 10);
    if (Number.isNaN(customer_id)) {
      return res.status(400).json({
        success: false,
        error: 'ID de cliente invalido'
      });
    }

    const { product_id: rawProductId, price: rawPrice, special_points: rawSpecialPoints } = req.body;

    if (rawProductId === undefined || rawProductId === null || rawProductId === '') {
      return res.status(400).json({
        success: false,
        error: 'El producto es requerido'
      });
    }
    const product_id = parseInt(rawProductId, 10);
    if (Number.isNaN(product_id)) {
      return res.status(400).json({
        success: false,
        error: 'El producto es invalido'
      });
    }

    if (rawPrice === undefined || rawPrice === null || rawPrice === '') {
      return res.status(400).json({
        success: false,
        error: 'El precio es requerido'
      });
    }
    const price = Number(rawPrice);
    if (Number.isNaN(price) || price < 0) {
      return res.status(400).json({
        success: false,
        error: 'El precio debe ser un numero mayor o igual a 0'
      });
    }

    let special_points = null;
    if (rawSpecialPoints !== undefined && rawSpecialPoints !== null && rawSpecialPoints !== '') {
      special_points = Number(rawSpecialPoints);
      if (Number.isNaN(special_points) || special_points < 0) {
        return res.status(400).json({
          success: false,
          error: 'Los puntos especiales deben ser un numero mayor o igual a 0'
        });
      }
    }

    // Verificar que el cliente existe
    const customer = await customerModel.getById(customer_id);
    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    const userId = req.user?.id || null;
    const specialPrice = await specialPriceModel.upsert(customer_id, product_id, price, special_points, userId);

    res.json({
      success: true,
      data: specialPrice,
      message: 'Precio especial guardado exitosamente'
    });
  } catch (error) {
    console.error('Error en upsert special price:', {
      message: error.message,
      code: error.code,
      detail: error.detail,
      constraint: error.constraint,
      stack: error.stack
    });
    res.status(500).json({
      success: false,
      error: 'Error al guardar el precio especial',
      detail: error.message,
      code: error.code
    });
  }
};

/**
 * Obtener precio aplicable para cliente y producto
 */
const getApplicablePrice = async (req, res) => {
  try {
    const { customer_id, product_id } = req.params;

    const priceInfo = await specialPriceModel.getApplicablePrice(customer_id, product_id);

    if (!priceInfo) {
      return res.status(404).json({
        success: false,
        error: 'Producto no encontrado'
      });
    }

    res.json({
      success: true,
      data: priceInfo
    });
  } catch (error) {
    console.error('Error en getApplicablePrice:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el precio aplicable'
    });
  }
};

module.exports = {
  getByCustomerId,
  getById,
  create,
  update,
  remove,
  upsert,
  getApplicablePrice
};
