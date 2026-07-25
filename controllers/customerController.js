const customerModel = require('../models/customerModel');

/**
 * Listar clientes con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, customer_type, loyalty_level, status, search, has_debt, follow_up } = req.query;
    const result = await customerModel.getAll({
      page,
      limit,
      customer_type,
      loyalty_level,
      status,
      search,
      has_debt,
      follow_up
    });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll customers:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los clientes'
    });
  }
};

/**
 * Listar clientes activos (para selects)
 * @query with_credit_only - Si es 'true', solo retorna clientes con crédito habilitado
 */
const list = async (req, res) => {
  try {
    const filters = {
      with_credit_only: req.query.with_credit_only === 'true'
    };
    const customers = await customerModel.getList(filters);
    res.json({
      success: true,
      data: customers
    });
  } catch (error) {
    console.error('Error en list customers:', error);
    res.status(500).json({
      success: false,
      error: 'Error al listar clientes'
    });
  }
};

/**
 * Obtener cliente por ID
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;
    const customer = await customerModel.getById(id);

    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    res.json({
      success: true,
      data: customer
    });
  } catch (error) {
    console.error('Error en getById customer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el cliente'
    });
  }
};

/**
 * Crear cliente
 */
const create = async (req, res) => {
  try {
    const {
      // Datos de usuario
      full_name,
      email,
      phone,
      password,
      birth_date,
      // Datos de cliente
      dni,
      customer_type,
      address,
      district,
      reference,
      latitude,
      longitude,
      loyalty_level,
      credit_limit,
      referrer_id
    } = req.body;

    // Validaciones requeridas
    if (!full_name) {
      return res.status(400).json({
        success: false,
        error: 'El nombre es requerido'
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

    if (!address) {
      return res.status(400).json({
        success: false,
        error: 'La dirección es requerida'
      });
    }

    // Validar tipo de cliente
    if (customer_type && !['PERSONA_NATURAL', 'NEGOCIO'].includes(customer_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de cliente inválido. Valores permitidos: PERSONA_NATURAL, NEGOCIO'
      });
    }

    // Validar nivel de lealtad
    if (loyalty_level && !['BRONCE', 'PLATA', 'ORO'].includes(loyalty_level)) {
      return res.status(400).json({
        success: false,
        error: 'Nivel de lealtad inválido. Valores permitidos: BRONCE, PLATA, ORO'
      });
    }

    // Verificar email duplicado (en toda la tabla users, no solo clientes)
    const existingEmail = await customerModel.getByEmail(email);
    if (existingEmail) {
      return res.status(400).json({
        success: false,
        error: existingEmail.customer_id
          ? 'Ya existe un cliente con ese email'
          : 'Ese email ya está registrado en el sistema (pertenece a un colaborador)'
      });
    }

    // Verificar referidor si se proporciona
    if (referrer_id) {
      const referrer = await customerModel.getById(referrer_id);
      if (!referrer) {
        return res.status(400).json({
          success: false,
          error: 'El cliente referidor no existe'
        });
      }
    }

    const userId = req.user?.id || null;
    const customer = await customerModel.create(
      { full_name, email, phone, password, birth_date },
      { dni, customer_type, address, district, reference, latitude, longitude, loyalty_level, credit_limit, referrer_id },
      userId
    );

    res.status(201).json({
      success: true,
      data: customer,
      message: 'Cliente creado exitosamente'
    });
  } catch (error) {
    console.error('Error en create customer:', error);
    if (error.code === '23505') {
      if (error.constraint === 'users_email_key') {
        return res.status(400).json({
          success: false,
          error: 'El email ya está registrado en el sistema'
        });
      }
      if (error.constraint === 'customers_referral_code_key') {
        return res.status(400).json({
          success: false,
          error: 'Error al generar código de referido, intente nuevamente'
        });
      }
      return res.status(400).json({
        success: false,
        error: 'Ya existe un registro con esos datos'
      });
    }
    res.status(500).json({
      success: false,
      error: 'Error al crear el cliente'
    });
  }
};

/**
 * Actualizar cliente
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      full_name,
      email,
      phone,
      birth_date,
      password,
      dni,
      customer_type,
      address,
      district,
      reference,
      latitude,
      longitude,
      loyalty_level,
      credit_limit,
      status
    } = req.body;

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    // Validar tipo de cliente
    if (customer_type && !['PERSONA_NATURAL', 'NEGOCIO'].includes(customer_type)) {
      return res.status(400).json({
        success: false,
        error: 'Tipo de cliente inválido'
      });
    }

    // Validar nivel de lealtad
    if (loyalty_level && !['BRONCE', 'PLATA', 'ORO'].includes(loyalty_level)) {
      return res.status(400).json({
        success: false,
        error: 'Nivel de lealtad inválido. Valores permitidos: BRONCE, PLATA, ORO'
      });
    }

    // Verificar email duplicado si se está cambiando
    if (email && email.toLowerCase() !== existing.email.toLowerCase()) {
      const existingEmail = await customerModel.getByEmail(email);
      if (existingEmail) {
        return res.status(400).json({
          success: false,
          error: existingEmail.customer_id
            ? 'Ya existe un cliente con ese email'
            : 'Ese email ya está registrado en el sistema (pertenece a un colaborador)'
        });
      }
    }

    const userId = req.user?.id || null;
    const customer = await customerModel.update(
      id,
      { full_name, email, phone, birth_date, password },
      { dni, customer_type, address, district, reference, latitude, longitude, loyalty_level, credit_limit, status },
      userId
    );

    res.json({
      success: true,
      data: customer,
      message: 'Cliente actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en update customer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el cliente'
    });
  }
};

/**
 * Inactivar cliente
 */
const deactivate = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    if (existing.status === 'inactive') {
      return res.status(400).json({
        success: false,
        error: 'El cliente ya está inactivo'
      });
    }

    if (existing.status === 'deleted') {
      return res.status(400).json({
        success: false,
        error: 'No se puede inactivar un cliente eliminado'
      });
    }

    const userId = req.user?.id || null;
    await customerModel.deactivate(id, userId);

    res.json({
      success: true,
      message: 'Cliente inactivado exitosamente'
    });
  } catch (error) {
    console.error('Error en deactivate customer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al inactivar el cliente'
    });
  }
};

/**
 * Reactivar cliente
 */
const activate = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    if (existing.status === 'active') {
      return res.status(400).json({
        success: false,
        error: 'El cliente ya está activo'
      });
    }

    if (existing.status === 'deleted') {
      return res.status(400).json({
        success: false,
        error: 'No se puede reactivar un cliente eliminado'
      });
    }

    const userId = req.user?.id || null;
    await customerModel.activate(id, userId);

    res.json({
      success: true,
      message: 'Cliente reactivado exitosamente'
    });
  } catch (error) {
    console.error('Error en activate customer:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al reactivar el cliente'
    });
  }
};

/**
 * Eliminar cliente definitivamente
 */
const remove = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    if (existing.status === 'deleted') {
      return res.status(400).json({
        success: false,
        error: 'El cliente ya está eliminado'
      });
    }

    const userId = req.user?.id || null;
    await customerModel.remove(id, userId);

    res.json({
      success: true,
      message: 'Cliente eliminado definitivamente'
    });
  } catch (error) {
    console.error('Error en remove customer:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar el cliente'
    });
  }
};

/**
 * Verificar préstamos pendientes de un cliente
 */
const checkPendingLoans = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    const pendingLoansInfo = await customerModel.checkPendingLoans(id);

    res.json({
      success: true,
      data: pendingLoansInfo
    });
  } catch (error) {
    console.error('Error en checkPendingLoans:', error);
    res.status(500).json({
      success: false,
      error: 'Error al verificar préstamos pendientes'
    });
  }
};

/**
 * Obtener referidos de un cliente
 */
const getReferrals = async (req, res) => {
  try {
    const { id } = req.params;

    const customer = await customerModel.getById(id);
    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    const referrals = await customerModel.getReferrals(id);

    res.json({
      success: true,
      data: referrals,
      count: referrals.length
    });
  } catch (error) {
    console.error('Error en getReferrals:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los referidos'
    });
  }
};

/**
 * Actualizar nivel de lealtad
 */
const updateLoyaltyLevel = async (req, res) => {
  try {
    const { id } = req.params;
    const { loyalty_level } = req.body;

    if (!['BRONCE', 'PLATA', 'ORO'].includes(loyalty_level)) {
      return res.status(400).json({
        success: false,
        error: 'Nivel debe ser BRONCE, PLATA u ORO'
      });
    }

    const existing = await customerModel.getById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Cliente no encontrado'
      });
    }

    const userId = req.user?.id || null;
    const customer = await customerModel.updateLoyaltyLevel(id, loyalty_level, userId);

    res.json({
      success: true,
      data: customer,
      message: 'Nivel de lealtad actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en updateLoyaltyLevel:', error);
    res.status(500).json({
      success: false,
      error: 'Error al actualizar el nivel de lealtad'
    });
  }
};

/**
 * Obtener clientes con cumpleaños por mes
 */
const getBirthdays = async (req, res) => {
  try {
    const { month } = req.query;
    const customers = await customerModel.getBirthdays(month ? parseInt(month) : null);

    res.json({
      success: true,
      data: customers,
      count: customers.length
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
 * Buscar cliente por código de referido
 */
const getByReferralCode = async (req, res) => {
  try {
    const { code } = req.params;

    if (!code) {
      return res.status(400).json({
        success: false,
        error: 'El código de referido es requerido'
      });
    }

    const customer = await customerModel.getByReferralCode(code);

    if (!customer) {
      return res.status(404).json({
        success: false,
        error: 'No se encontró cliente con ese código'
      });
    }

    res.json({
      success: true,
      data: customer
    });
  } catch (error) {
    console.error('Error en getByReferralCode:', error);
    res.status(500).json({
      success: false,
      error: 'Error al buscar por código de referido'
    });
  }
};

module.exports = {
  getAll,
  list,
  getById,
  getByReferralCode,
  create,
  update,
  deactivate,
  activate,
  remove,
  checkPendingLoans,
  getReferrals,
  updateLoyaltyLevel,
  getBirthdays
};
