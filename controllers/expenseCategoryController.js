const expenseCategoryModel = require('../models/expenseCategoryModel');

/**
 * CONTROLADOR DE CATEGORÍAS DE GASTOS
 */

/**
 * Obtener todas las categorías
 */
const getAll = async (req, res) => {
  try {
    const includeInactive = req.query.include_inactive === 'true';
    const categories = await expenseCategoryModel.getAll(includeInactive);
    res.json({ success: true, data: categories });
  } catch (error) {
    console.error('Error en getAll expense categories:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener categoría por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const category = await expenseCategoryModel.getById(id);

    if (!category) {
      return res.status(404).json({ success: false, message: 'Categoría no encontrada' });
    }

    res.json({ success: true, data: category });
  } catch (error) {
    console.error('Error en getById expense category:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Crear categoría
 */
const create = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { name, description, display_order, cost_type } = req.body;

    if (!name) {
      return res.status(400).json({ success: false, message: 'El nombre es requerido' });
    }

    const category = await expenseCategoryModel.create({
      name,
      description,
      display_order,
      cost_type
    }, userId);

    res.status(201).json({
      success: true,
      data: category,
      message: 'Categoría creada exitosamente'
    });
  } catch (error) {
    console.error('Error en create expense category:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Actualizar categoría
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const category = await expenseCategoryModel.update(id, req.body, userId);

    res.json({
      success: true,
      data: category,
      message: 'Categoría actualizada exitosamente'
    });
  } catch (error) {
    console.error('Error en update expense category:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Eliminar categoría
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    await expenseCategoryModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Categoría eliminada exitosamente'
    });
  } catch (error) {
    console.error('Error en remove expense category:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Reordenar categorías
 */
const reorder = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { ordered_ids } = req.body;

    if (!ordered_ids || !Array.isArray(ordered_ids)) {
      return res.status(400).json({
        success: false,
        message: 'Se requiere un array de IDs ordenados'
      });
    }

    const categories = await expenseCategoryModel.reorder(ordered_ids, userId);

    res.json({
      success: true,
      data: categories,
      message: 'Categorías reordenadas exitosamente'
    });
  } catch (error) {
    console.error('Error en reorder expense categories:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getAll,
  getById,
  create,
  update,
  remove,
  reorder
};
