const bonusScaleModel = require('../models/bonusScaleModel');

/**
 * Listar escalas de bonos
 */
const getAll = async (req, res) => {
  try {
    const { brand_id, status } = req.query;
    const scales = await bonusScaleModel.getAll({ brand_id, status });

    res.json({
      success: true,
      data: scales
    });
  } catch (error) {
    console.error('Error en getAll bonus scales:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las escalas de bonos'
    });
  }
};

/**
 * Obtener escala por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const scale = await bonusScaleModel.getById(id);

    if (!scale) {
      return res.status(404).json({
        success: false,
        error: 'Escala de bono no encontrada'
      });
    }

    res.json({
      success: true,
      data: scale
    });
  } catch (error) {
    console.error('Error en getById bonus scale:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener la escala de bono'
    });
  }
};

/**
 * Obtener bono según precio
 */
const getBonusByPrice = async (req, res) => {
  try {
    const { price, brand_id } = req.query;

    if (!price) {
      return res.status(400).json({
        success: false,
        error: 'El precio es requerido'
      });
    }

    const bonusAmount = await bonusScaleModel.getBonusByPrice(parseFloat(price), brand_id || null);

    res.json({
      success: true,
      data: {
        price: parseFloat(price),
        bonus_amount: bonusAmount
      }
    });
  } catch (error) {
    console.error('Error en getBonusByPrice:', error);
    res.status(500).json({
      success: false,
      error: 'Error al calcular el bono'
    });
  }
};

/**
 * Crear escala de bono
 */
const create = async (req, res) => {
  try {
    const { brand_id, min_price, max_price, bonus_amount } = req.body;

    // Validaciones
    if (min_price === undefined || min_price === null) {
      return res.status(400).json({
        success: false,
        error: 'El precio mínimo es requerido'
      });
    }

    if (max_price === undefined || max_price === null) {
      return res.status(400).json({
        success: false,
        error: 'El precio máximo es requerido'
      });
    }

    if (bonus_amount === undefined || bonus_amount === null) {
      return res.status(400).json({
        success: false,
        error: 'El monto del bono es requerido'
      });
    }

    if (parseFloat(min_price) > parseFloat(max_price)) {
      return res.status(400).json({
        success: false,
        error: 'El precio mínimo no puede ser mayor al precio máximo'
      });
    }

    if (parseFloat(bonus_amount) < 0) {
      return res.status(400).json({
        success: false,
        error: 'El monto del bono no puede ser negativo'
      });
    }

    const userId = req.user?.id || null;
    const scale = await bonusScaleModel.create({
      brand_id,
      min_price,
      max_price,
      bonus_amount
    }, userId);

    res.status(201).json({
      success: true,
      data: scale,
      message: 'Escala de bono creada exitosamente'
    });
  } catch (error) {
    console.error('Error en create bonus scale:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear la escala de bono'
    });
  }
};

/**
 * Actualizar escala de bono
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { brand_id, min_price, max_price, bonus_amount, status } = req.body;

    const existing = await bonusScaleModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Escala de bono no encontrada'
      });
    }

    // Validaciones
    const finalMinPrice = min_price !== undefined ? min_price : existing.min_price;
    const finalMaxPrice = max_price !== undefined ? max_price : existing.max_price;

    if (parseFloat(finalMinPrice) > parseFloat(finalMaxPrice)) {
      return res.status(400).json({
        success: false,
        error: 'El precio mínimo no puede ser mayor al precio máximo'
      });
    }

    if (bonus_amount !== undefined && parseFloat(bonus_amount) < 0) {
      return res.status(400).json({
        success: false,
        error: 'El monto del bono no puede ser negativo'
      });
    }

    const userId = req.user?.id || null;
    const scale = await bonusScaleModel.update(id, {
      brand_id,
      min_price,
      max_price,
      bonus_amount,
      status
    }, userId);

    res.json({
      success: true,
      data: scale,
      message: 'Escala de bono actualizada exitosamente'
    });
  } catch (error) {
    console.error('Error en update bonus scale:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar la escala de bono'
    });
  }
};

/**
 * Eliminar escala de bono
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await bonusScaleModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Escala de bono no encontrada'
      });
    }

    const userId = req.user?.id || null;
    await bonusScaleModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Escala de bono eliminada exitosamente'
    });
  } catch (error) {
    console.error('Error en remove bonus scale:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar la escala de bono'
    });
  }
};

module.exports = {
  getAll,
  getById,
  getBonusByPrice,
  create,
  update,
  remove
};
