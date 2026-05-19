const configurationModel = require('../models/configurationModel');

/**
 * GET /api/configurations
 * Obtener todas las configuraciones con paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, status, search } = req.query;
    const result = await configurationModel.getAll({ page, limit, status, search });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener configuraciones:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener configuraciones'
    });
  }
};

/**
 * GET /api/configurations/list
 * Obtener todas las configuraciones activas (para selects)
 */
const getAllSimple = async (req, res) => {
  try {
    const configurations = await configurationModel.getAllSimple();

    res.json({
      success: true,
      data: configurations
    });
  } catch (error) {
    console.error('Error al obtener configuraciones:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener configuraciones'
    });
  }
};

/**
 * GET /api/configurations/:id
 * Obtener configuración por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const configuration = await configurationModel.getById(id);

    if (!configuration) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada'
      });
    }

    res.json({
      success: true,
      data: configuration
    });
  } catch (error) {
    console.error('Error al obtener configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener configuración'
    });
  }
};

/**
 * GET /api/configurations/key/:key
 * Obtener configuración por key
 */
const getByKey = async (req, res) => {
  try {
    const { key } = req.params;
    const configuration = await configurationModel.getByKey(key);

    if (!configuration) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada'
      });
    }

    res.json({
      success: true,
      data: configuration
    });
  } catch (error) {
    console.error('Error al obtener configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener configuración'
    });
  }
};

/**
 * GET /api/configurations/value/:key
 * Obtener solo el valor de una configuración por key
 */
const getValue = async (req, res) => {
  try {
    const { key } = req.params;
    const value = await configurationModel.getValue(key);

    if (value === null) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada o inactiva'
      });
    }

    res.json({
      success: true,
      value
    });
  } catch (error) {
    console.error('Error al obtener valor de configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener valor de configuración'
    });
  }
};

/**
 * POST /api/configurations
 * Crear nueva configuración
 */
const create = async (req, res) => {
  try {
    const { key, value, description, status } = req.body;

    if (!key || !value) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: key, value'
      });
    }

    if (key.length > 50) {
      return res.status(400).json({
        success: false,
        error: 'El key no debe exceder 50 caracteres'
      });
    }

    if (value.length > 255) {
      return res.status(400).json({
        success: false,
        error: 'El value no debe exceder 255 caracteres'
      });
    }

    const existingConfig = await configurationModel.getByKey(key);
    if (existingConfig) {
      return res.status(409).json({
        success: false,
        error: 'El key de configuración ya existe'
      });
    }

    const configuration = await configurationModel.create(
      { key, value, description, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Configuración creada exitosamente',
      data: configuration
    });
  } catch (error) {
    console.error('Error al crear configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear configuración'
    });
  }
};

/**
 * PUT /api/configurations/:id
 * Actualizar configuración por ID
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { key, value, description, status } = req.body;

    const existingConfig = await configurationModel.getById(id);
    if (!existingConfig) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada'
      });
    }

    if (key && key !== existingConfig.key) {
      const keyExists = await configurationModel.getByKey(key);
      if (keyExists) {
        return res.status(409).json({
          success: false,
          error: 'El key de configuración ya existe'
        });
      }
    }

    if (key && key.length > 50) {
      return res.status(400).json({
        success: false,
        error: 'El key no debe exceder 50 caracteres'
      });
    }

    if (value && value.length > 255) {
      return res.status(400).json({
        success: false,
        error: 'El value no debe exceder 255 caracteres'
      });
    }

    const configuration = await configurationModel.update(
      id,
      { key, value, description, status },
      req.user?.id
    );

    res.json({
      success: true,
      message: 'Configuración actualizada exitosamente',
      data: configuration
    });
  } catch (error) {
    console.error('Error al actualizar configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar configuración'
    });
  }
};

/**
 * PUT /api/configurations/key/:key
 * Actualizar configuración por key
 */
const updateByKey = async (req, res) => {
  try {
    const { key } = req.params;
    const { value } = req.body;

    if (!value) {
      return res.status(400).json({
        success: false,
        error: 'Campo requerido: value'
      });
    }

    if (value.length > 255) {
      return res.status(400).json({
        success: false,
        error: 'El value no debe exceder 255 caracteres'
      });
    }

    const existingConfig = await configurationModel.getByKey(key);
    if (!existingConfig) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada'
      });
    }

    const configuration = await configurationModel.updateByKey(key, value, req.user?.id);

    res.json({
      success: true,
      message: 'Configuración actualizada exitosamente',
      data: configuration
    });
  } catch (error) {
    console.error('Error al actualizar configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar configuración'
    });
  }
};

/**
 * DELETE /api/configurations/:id
 * Eliminar configuración (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const configuration = await configurationModel.remove(id, req.user?.id);

    if (!configuration) {
      return res.status(404).json({
        success: false,
        error: 'Configuración no encontrada'
      });
    }

    res.json({
      success: true,
      message: 'Configuración eliminada exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar configuración:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar configuración'
    });
  }
};

module.exports = {
  getAll,
  getAllSimple,
  getById,
  getByKey,
  getValue,
  create,
  update,
  updateByKey,
  remove
};
