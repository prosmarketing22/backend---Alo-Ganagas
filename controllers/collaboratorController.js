const collaboratorModel = require('../models/collaboratorModel');
const rolesModel = require('../models/rolesModel');

/**
 * Listar colaboradores con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, role_id, status, search } = req.query;
    const result = await collaboratorModel.getAll({
      page,
      limit,
      role_id,
      status,
      search
    });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll collaborators:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los colaboradores'
    });
  }
};

/**
 * Listar colaboradores activos (para selects)
 */
const list = async (req, res) => {
  try {
    const { role_id } = req.query;
    const result = await collaboratorModel.getAll({
      page: 1,
      limit: 1000,
      status: 'active',
      role_id
    });

    res.json({
      success: true,
      data: result.data
    });
  } catch (error) {
    console.error('Error en list collaborators:', error);
    res.status(500).json({
      success: false,
      error: 'Error al listar colaboradores activos'
    });
  }
};

/**
 * Obtener solo repartidores activos
 */
const getDeliverymen = async (req, res) => {
  try {
    const deliverymen = await collaboratorModel.getDeliverymen();

    res.json({
      success: true,
      data: deliverymen
    });
  } catch (error) {
    console.error('Error en getDeliverymen:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener repartidores'
    });
  }
};

/**
 * Obtener cumpleaños del mes
 */
const getBirthdays = async (req, res) => {
  try {
    const { month } = req.query;
    const currentMonth = month ? parseInt(month) : new Date().getMonth() + 1;

    if (currentMonth < 1 || currentMonth > 12) {
      return res.status(400).json({
        success: false,
        error: 'Mes inválido. Debe estar entre 1 y 12'
      });
    }

    const birthdays = await collaboratorModel.getBirthdays(currentMonth);

    res.json({
      success: true,
      data: birthdays
    });
  } catch (error) {
    console.error('Error en getBirthdays:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener cumpleaños'
    });
  }
};

/**
 * Obtener colaborador por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const collaborator = await collaboratorModel.getById(id);

    if (!collaborator) {
      return res.status(404).json({
        success: false,
        error: 'Colaborador no encontrado'
      });
    }

    res.json({
      success: true,
      data: collaborator
    });
  } catch (error) {
    console.error('Error en getById collaborator:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el colaborador'
    });
  }
};

/**
 * Crear colaborador
 */
const create = async (req, res) => {
  try {
    const {
      full_name,
      email,
      phone,
      password,
      role_id,
      birth_date,
      status
    } = req.body;

    if (!full_name) {
      return res.status(400).json({
        success: false,
        error: 'El nombre completo es requerido'
      });
    }

    if (!email) {
      return res.status(400).json({
        success: false,
        error: 'El email es requerido'
      });
    }

    if (!password) {
      return res.status(400).json({
        success: false,
        error: 'La contraseña es requerida'
      });
    }

    if (!role_id) {
      return res.status(400).json({
        success: false,
        error: 'El rol es requerido'
      });
    }

    if (![1, 2, 3].includes(parseInt(role_id))) {
      return res.status(400).json({
        success: false,
        error: 'Rol inválido. Solo se permiten: GERENTE (1), BASE (2), REPARTIDOR (3)'
      });
    }

    const role = await rolesModel.getById(role_id);
    if (!role) {
      return res.status(400).json({
        success: false,
        error: 'El rol especificado no existe'
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const existing = await collaboratorModel.getByEmail(normalizedEmail);
    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Ya existe un usuario con ese email'
      });
    }

    const userId = req.user?.id || null;
    const collaborator = await collaboratorModel.create({
      full_name,
      email: normalizedEmail,
      phone,
      password,
      role_id,
      birth_date,
      status
    }, userId);

    res.status(201).json({
      success: true,
      data: collaborator,
      message: 'Colaborador creado exitosamente'
    });
  } catch (error) {
    console.error('Error en create collaborator:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear el colaborador'
    });
  }
};

/**
 * Actualizar colaborador
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      full_name,
      email,
      phone,
      password,
      role_id,
      birth_date,
      status
    } = req.body;

    const existing = await collaboratorModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Colaborador no encontrado'
      });
    }

    if (role_id !== undefined && ![1, 2, 3].includes(parseInt(role_id))) {
      return res.status(400).json({
        success: false,
        error: 'Rol inválido. Solo se permiten: GERENTE (1), BASE (2), REPARTIDOR (3)'
      });
    }

    if (role_id !== undefined) {
      const role = await rolesModel.getById(role_id);
      if (!role) {
        return res.status(400).json({
          success: false,
          error: 'El rol especificado no existe'
        });
      }
    }

    const normalizedEmail = email ? email.toLowerCase().trim() : undefined;

    if (normalizedEmail && normalizedEmail !== existing.email) {
      const duplicate = await collaboratorModel.getByEmail(normalizedEmail);
      if (duplicate) {
        return res.status(400).json({
          success: false,
          error: 'Ya existe un usuario con ese email'
        });
      }
    }

    const userId = req.user?.id || null;
    const collaborator = await collaboratorModel.update(id, {
      full_name,
      email: normalizedEmail,
      phone,
      password,
      role_id,
      birth_date,
      status
    }, userId);

    res.json({
      success: true,
      data: collaborator,
      message: 'Colaborador actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update collaborator:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el colaborador'
    });
  }
};

/**
 * Eliminar colaborador (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await collaboratorModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Colaborador no encontrado'
      });
    }

    if (parseInt(id) === req.user?.id) {
      return res.status(400).json({
        success: false,
        error: 'No puedes eliminarte a ti mismo'
      });
    }

    const userId = req.user?.id || null;
    await collaboratorModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Colaborador eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error en remove collaborator:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar el colaborador'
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
  getDeliverymen,
  getBirthdays
};
