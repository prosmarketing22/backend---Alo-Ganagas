const bcrypt = require('bcrypt');
const usersModel = require('../models/usersModel');
const passwordVault = require('../models/customerPasswordVault');

/**
 * GET /api/users
 * Obtener todos los usuarios con paginación y filtros
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, status, role_id, search } = req.query;
    const result = await usersModel.getAll({ page, limit, status, role_id, search });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Error al obtener usuarios:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener usuarios'
    });
  }
};

/**
 * GET /api/users/:id
 * Obtener usuario por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await usersModel.getById(id);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuario no encontrado'
      });
    }

    res.json({
      success: true,
      data: user
    });
  } catch (error) {
    console.error('Error al obtener usuario:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener usuario'
    });
  }
};

/**
 * POST /api/users
 * Crear nuevo usuario
 */
const create = async (req, res) => {
  try {
    const { full_name, email, phone, password, role_id, birth_date, status } = req.body;

    // Validaciones
    if (!full_name || !email || !password || !role_id) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: full_name, email, password, role_id'
      });
    }

    // Normalizar email a minúsculas
    const normalizedEmail = email.toLowerCase().trim();

    // Verificar email único
    const existingUser = await usersModel.getByEmail(normalizedEmail);
    if (existingUser) {
      return res.status(409).json({
        success: false,
        error: 'El email ya está registrado'
      });
    }

    // Hash de contraseña
    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await usersModel.create(
      { full_name, email: normalizedEmail, phone, password: hashedPassword, role_id, birth_date, status },
      req.user?.id
    );

    res.status(201).json({
      success: true,
      message: 'Usuario creado exitosamente',
      data: user
    });
  } catch (error) {
    console.error('Error al crear usuario:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear usuario'
    });
  }
};

/**
 * PUT /api/users/:id
 * Actualizar usuario
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const { full_name, email, phone, password, role_id, birth_date, status } = req.body;

    // Verificar que el usuario existe
    const existingUser = await usersModel.getById(id);
    if (!existingUser) {
      return res.status(404).json({
        success: false,
        error: 'Usuario no encontrado'
      });
    }

    // Normalizar email a minúsculas
    const normalizedEmail = email ? email.toLowerCase().trim() : undefined;

    // Si se cambia el email, verificar que no exista
    if (normalizedEmail && normalizedEmail !== existingUser.email) {
      const emailExists = await usersModel.getByEmail(normalizedEmail);
      if (emailExists) {
        return res.status(409).json({
          success: false,
          error: 'El email ya está registrado'
        });
      }
    }

    // Preparar datos para actualizar
    const updateData = { full_name, email: normalizedEmail, phone, role_id, birth_date, status };

    // Si se proporciona nueva contraseña, hashearla
    if (password) {
      updateData.password = await bcrypt.hash(password, 10);
    }

    const user = await usersModel.update(id, updateData, req.user?.id);
    if (password) {
      // Si el usuario es un cliente, guarda la copia cifrada que se envía en su acceso a la App
      await passwordVault.rememberQuietly(null, {
        userId: Number(id),
        plain: password,
        actorId: req.user?.id,
        source: passwordVault.SOURCES.USUARIOS
      });
    }

    res.json({
      success: true,
      message: 'Usuario actualizado exitosamente',
      data: user
    });
  } catch (error) {
    console.error('Error al actualizar usuario:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar usuario'
    });
  }
};

/**
 * DELETE /api/users/:id
 * Eliminar usuario (soft delete)
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    // No permitir auto-eliminación
    if (parseInt(id) === req.user?.id) {
      return res.status(400).json({
        success: false,
        error: 'No puedes eliminarte a ti mismo'
      });
    }

    const user = await usersModel.remove(id, req.user?.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuario no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Usuario eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error al eliminar usuario:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar usuario'
    });
  }
};

/**
 * POST /api/users/:id/unlock
 * Desbloquear cuenta de usuario
 */
const unlockAccount = async (req, res) => {
  try {
    const { id } = req.params;

    const user = await usersModel.unlockAccount(id, req.user?.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuario no encontrado'
      });
    }

    res.json({
      success: true,
      message: 'Cuenta desbloqueada exitosamente',
      data: user
    });
  } catch (error) {
    console.error('Error al desbloquear cuenta:', error);
    res.status(500).json({
      success: false,
      error: 'Error al desbloquear cuenta'
    });
  }
};

module.exports = {
  getAll,
  getById,
  create,
  update,
  remove,
  unlockAccount
};
