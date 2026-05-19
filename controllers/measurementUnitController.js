const measurementUnitModel = require('../models/measurementUnitModel');

/**
 * Listar unidades de medida con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, is_active, search } = req.query;
    const isActiveParam = is_active === 'true' ? true : is_active === 'false' ? false : undefined;
    const result = await measurementUnitModel.getAll({ page, limit, is_active: isActiveParam, search });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll measurement units:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las unidades de medida'
    });
  }
};

/**
 * Listar unidades activas para selects
 */
const list = async (req, res) => {
  try {
    const units = await measurementUnitModel.list();

    res.json({
      success: true,
      data: units
    });
  } catch (error) {
    console.error('Error en list measurement units:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las unidades de medida'
    });
  }
};

/**
 * Obtener unidad por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const unit = await measurementUnitModel.getById(id);

    if (!unit) {
      return res.status(404).json({
        success: false,
        error: 'Unidad de medida no encontrada'
      });
    }

    res.json({
      success: true,
      data: unit
    });
  } catch (error) {
    console.error('Error en getById measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener la unidad de medida'
    });
  }
};

/**
 * Crear unidad de medida
 */
const create = async (req, res) => {
  try {
    const { code, name, abbreviation, description, is_active } = req.body;

    if (!code || !name || !abbreviation) {
      return res.status(400).json({
        success: false,
        error: 'Código, nombre y abreviatura son requeridos'
      });
    }

    if (code.length > 20) {
      return res.status(400).json({
        success: false,
        error: 'El código no puede tener más de 20 caracteres'
      });
    }

    if (abbreviation.length > 10) {
      return res.status(400).json({
        success: false,
        error: 'La abreviatura no puede tener más de 10 caracteres'
      });
    }

    const existing = await measurementUnitModel.getByCode(code.toUpperCase());
    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Ya existe una unidad de medida con ese código'
      });
    }

    const unit = await measurementUnitModel.create({ code, name, abbreviation, description, is_active });

    res.status(201).json({
      success: true,
      data: unit,
      message: 'Unidad de medida creada exitosamente'
    });
  } catch (error) {
    console.error('Error en create measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear la unidad de medida'
    });
  }
};

/**
 * Actualizar unidad de medida
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { code, name, abbreviation, description, is_active } = req.body;

    const existing = await measurementUnitModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Unidad de medida no encontrada'
      });
    }

    if (code && code.toUpperCase() !== existing.code) {
      const duplicate = await measurementUnitModel.getByCode(code.toUpperCase());
      if (duplicate) {
        return res.status(400).json({
          success: false,
          error: 'Ya existe una unidad de medida con ese código'
        });
      }
    }

    const unit = await measurementUnitModel.update(id, { code, name, abbreviation, description, is_active });

    res.json({
      success: true,
      data: unit,
      message: 'Unidad de medida actualizada exitosamente'
    });
  } catch (error) {
    console.error('Error en update measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar la unidad de medida'
    });
  }
};

/**
 * Eliminar unidad de medida
 * Solo si no tiene productos asociados
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await measurementUnitModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Unidad de medida no encontrada'
      });
    }

    const productCount = await measurementUnitModel.countProducts(id);
    if (productCount > 0) {
      return res.status(400).json({
        success: false,
        error: `No se puede eliminar. Hay ${productCount} producto(s) usando esta unidad de medida`
      });
    }

    await measurementUnitModel.remove(id);

    res.json({
      success: true,
      message: 'Unidad de medida eliminada exitosamente'
    });
  } catch (error) {
    console.error('Error en remove measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar la unidad de medida'
    });
  }
};

/**
 * Alternar estado activo/inactivo
 */
const toggleActive = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await measurementUnitModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Unidad de medida no encontrada'
      });
    }

    const unit = await measurementUnitModel.toggleActive(id);
    const action = unit.is_active ? 'activada' : 'desactivada';

    res.json({
      success: true,
      data: unit,
      message: `Unidad de medida ${action} exitosamente`
    });
  } catch (error) {
    console.error('Error en toggleActive measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al cambiar el estado de la unidad de medida'
    });
  }
};

/**
 * Verificar si la unidad tiene productos asociados
 */
const checkProducts = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await measurementUnitModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Unidad de medida no encontrada'
      });
    }

    const productCount = await measurementUnitModel.countProducts(id);

    res.json({
      success: true,
      data: {
        unitId: parseInt(id),
        unitName: existing.name,
        productCount,
        hasProducts: productCount > 0
      }
    });
  } catch (error) {
    console.error('Error en checkProducts measurement unit:', error);
    res.status(500).json({
      success: false,
      error: 'Error al verificar productos de la unidad'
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
  toggleActive,
  checkProducts
};
