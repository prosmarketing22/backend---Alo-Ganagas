const brandModel = require('../models/brandModel');

/**
 * Listar marcas con filtros y paginación
 */
const list = async (req, res) => {
  try {
    const { page, limit, status, name, product_type } = req.query;
    const result = await brandModel.getAll({ page, limit, status, name, product_type });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en list brands:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las marcas'
    });
  }
};

/**
 * Obtener marca por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const brand = await brandModel.getById(id);

    if (!brand) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    res.json({
      success: true,
      data: brand
    });
  } catch (error) {
    console.error('Error en getById brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener la marca'
    });
  }
};

/**
 * Crear marca
 */
const create = async (req, res) => {
  try {
    const { name, description, product_type, status } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        error: 'El nombre es requerido'
      });
    }

    const validProductTypes = ['BALON_GAS', 'BIDON_AGUA', 'ACCESORIO'];
    if (product_type && !validProductTypes.includes(product_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de producto inválido'
      });
    }

    const existing = await brandModel.getByName(name);
    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Ya existe una marca con ese nombre'
      });
    }

    const userId = req.user?.id || null;
    const brand = await brandModel.create({ name, description, product_type, status }, userId);

    res.status(201).json({
      success: true,
      data: brand,
      message: 'Marca creada exitosamente'
    });
  } catch (error) {
    console.error('Error en create brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear la marca'
    });
  }
};

/**
 * Actualizar marca
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, product_type, status } = req.body;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    const validProductTypes = ['BALON_GAS', 'BIDON_AGUA', 'ACCESORIO'];
    if (product_type && !validProductTypes.includes(product_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de producto inválido'
      });
    }

    if (name && name !== existing.name) {
      const duplicate = await brandModel.getByName(name);
      if (duplicate) {
        return res.status(400).json({
          success: false,
          error: 'Ya existe una marca con ese nombre'
        });
      }
    }

    const userId = req.user?.id || null;
    const brand = await brandModel.update(id, { name, description, product_type, status }, userId);

    res.json({
      success: true,
      data: brand,
      message: 'Marca actualizada exitosamente'
    });
  } catch (error) {
    console.error('Error en update brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar la marca'
    });
  }
};

/**
 * Eliminar marca (soft delete - cambia a 'deleted')
 * El registro ya no será visible en el frontend
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    if (existing.status === brandModel.ENTITY_STATUS.DELETED) {
      return res.status(400).json({
        success: false,
        error: 'La marca ya está eliminada'
      });
    }

    const userId = req.user?.id || null;
    await brandModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Marca eliminada exitosamente'
    });
  } catch (error) {
    console.error('Error en remove brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar la marca'
    });
  }
};

/**
 * Desactivar marca (cambia a 'inactive')
 * El registro sigue visible pero no utilizable
 */
const deactivate = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    if (existing.status !== brandModel.ENTITY_STATUS.ACTIVE) {
      return res.status(400).json({
        success: false,
        error: 'Solo se pueden desactivar marcas activas'
      });
    }

    const userId = req.user?.id || null;
    const brand = await brandModel.deactivate(id, userId);

    res.json({
      success: true,
      data: brand,
      message: 'Marca desactivada exitosamente'
    });
  } catch (error) {
    console.error('Error en deactivate brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al desactivar la marca'
    });
  }
};

/**
 * Activar marca (cambia a 'active')
 * Reactiva un registro inactivo
 */
const activate = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    if (existing.status !== brandModel.ENTITY_STATUS.INACTIVE) {
      return res.status(400).json({
        success: false,
        error: 'Solo se pueden activar marcas inactivas'
      });
    }

    const userId = req.user?.id || null;
    const brand = await brandModel.activate(id, userId);

    res.json({
      success: true,
      data: brand,
      message: 'Marca activada exitosamente'
    });
  } catch (error) {
    console.error('Error en activate brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al activar la marca'
    });
  }
};

/**
 * Alternar estado entre active/inactive
 */
const toggleStatus = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    if (existing.status === brandModel.ENTITY_STATUS.DELETED) {
      return res.status(400).json({
        success: false,
        error: 'No se puede cambiar el estado de una marca eliminada'
      });
    }

    const userId = req.user?.id || null;
    const brand = await brandModel.toggleStatus(id, userId);

    const action = brand.status === brandModel.ENTITY_STATUS.ACTIVE ? 'activada' : 'desactivada';

    res.json({
      success: true,
      data: brand,
      message: `Marca ${action} exitosamente`
    });
  } catch (error) {
    console.error('Error en toggleStatus brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al cambiar el estado de la marca'
    });
  }
};

/**
 * Verificar si la marca tiene productos asociados
 * Retorna el conteo de productos para mostrar advertencia antes de eliminar
 */
const checkProducts = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await brandModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Marca no encontrada'
      });
    }

    const productCount = await brandModel.countProducts(id);

    res.json({
      success: true,
      data: {
        brandId: parseInt(id),
        brandName: existing.name,
        productCount,
        hasProducts: productCount > 0
      }
    });
  } catch (error) {
    console.error('Error en checkProducts brand:', error);
    res.status(500).json({
      success: false,
      error: 'Error al verificar productos de la marca'
    });
  }
};

module.exports = {
  list,
  getById,
  create,
  update,
  remove,
  deactivate,
  activate,
  toggleStatus,
  checkProducts
};
