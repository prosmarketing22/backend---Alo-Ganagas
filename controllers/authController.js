const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const {
  findUserByEmail,
  checkAccountLock,
  updateLastLogin,
  incrementFailedAttempts,
  registerCustomer,
  findCustomerByReferralCode,
  MAX_FAILED_ATTEMPTS
} = require('../models/authModel');
const appAccessModel = require('../models/appAccessModel');
const { SOURCES: PASSWORD_SOURCES } = require('../models/customerPasswordVault');
const { notifyAccessChanged } = require('../services/appAccessNotifier');

/**
 * Ingreso de un cliente a la App: guarda (cifrada) su contraseña para poder
 * enviársela en el acceso por WhatsApp y, si es su primer ingreso, avisa a
 * Gerencia y Base que la cuenta quedó activada. Nunca hace fallar el login.
 */
const handleCustomerLogin = async (userId, { firstLogin }, password, source = PASSWORD_SOURCES.INGRESO) => {
  try {
    const { customerId } = await appAccessModel.onCustomerLogin(userId, password, source);
    if (firstLogin && customerId) {
      notifyAccessChanged({ customerId, reason: 'activated', userId });
    }
  } catch (error) {
    console.error('No se pudo registrar el ingreso del cliente a la App:', error.message);
  }
};

// Roles usados desde el APK móvil (Capacitor) — token de larga duración
// para que la sesión persista entre reaperturas del app.
const MOBILE_ROLES = ['CLIENTE', 'REPARTIDOR'];
const getTokenExpiry = (roleCode) => (MOBILE_ROLES.includes(roleCode) ? '365d' : '8h');

/**
 * Login de usuario
 * POST /api/auth/login
 * Body: { email, password }
 */
const login = async (req, res) => {
  const { email, password } = req.body;

  // Validar campos requeridos
  if (!email || !password) {
    return res.status(400).json({
      success: false,
      error: 'Email y contraseña son requeridos'
    });
  }

  // Validar formato de email básico
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({
      success: false,
      error: 'Formato de email inválido'
    });
  }

  try {
    // Buscar usuario con su rol y permisos
    const user = await findUserByEmail(email.toLowerCase().trim());

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Credenciales inválidas'
      });
    }

    // Verificar si la cuenta está bloqueada
    const lockStatus = checkAccountLock(user);
    if (lockStatus.isLocked) {
      return res.status(423).json({
        success: false,
        error: `Cuenta bloqueada temporalmente. Intenta de nuevo en ${lockStatus.remainingMinutes} minuto(s).`,
        locked: true,
        remainingMinutes: lockStatus.remainingMinutes
      });
    }

    // Comparar contraseñas con bcrypt
    const passwordMatch = await bcrypt.compare(password, user.password);

    if (!passwordMatch) {
      // Incrementar intentos fallidos
      const failedResult = await incrementFailedAttempts(email);

      if (failedResult.isLocked) {
        return res.status(423).json({
          success: false,
          error: `Demasiados intentos fallidos. Cuenta bloqueada por ${failedResult.lockDurationMinutes} minutos.`,
          locked: true,
          remainingMinutes: failedResult.lockDurationMinutes
        });
      }

      const remainingAttempts = MAX_FAILED_ATTEMPTS - failedResult.attempts;
      return res.status(401).json({
        success: false,
        error: 'Contraseña incorrecta',
        remainingAttempts: remainingAttempts > 0 ? remainingAttempts : 0
      });
    }

    // Login exitoso - Actualizar ultimo login y resetear intentos
    const loginInfo = await updateLastLogin(user.id);
    if (user.role_code === 'CLIENTE') {
      await handleCustomerLogin(user.id, loginInfo, password);
    }

    // Generar token JWT (larga duración para roles del APK móvil)
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        role_id: user.role_id,
        role_code: user.role_code
      },
      process.env.JWT_SECRET,
      { expiresIn: getTokenExpiry(user.role_code) }
    );

    // Responder con datos del usuario + permisos
    res.json({
      success: true,
      message: 'Login exitoso',
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role_id: user.role_id,
        role_name: user.role_name,
        role_code: user.role_code,
        permissions: user.permissions
      }
    });

  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({
      success: false,
      error: 'Error interno del servidor'
    });
  }
};

/**
 * Verificar token JWT
 * GET /api/auth/verify
 * Headers: Authorization: Bearer <token>
 */
const verifyToken = async (req, res) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Token no proporcionado'
    });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Buscar usuario actualizado
    const user = await findUserByEmail(decoded.email);

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Usuario no encontrado o inactivo'
      });
    }

    res.json({
      success: true,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role_id: user.role_id,
        role_name: user.role_name,
        role_code: user.role_code,
        permissions: user.permissions
      }
    });

  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: 'Token expirado'
      });
    }
    return res.status(401).json({
      success: false,
      error: 'Token inválido'
    });
  }
};

/**
 * Registro público de cliente
 * POST /api/auth/register
 * Body: { full_name, email, password, phone, birth_date, dni, customer_type, address, district, reference, referrer_code }
 */
const register = async (req, res) => {
  const {
    full_name,
    email,
    password,
    phone,
    birth_date,
    dni,
    customer_type,
    address,
    district,
    reference,
    referrer_code
  } = req.body;

  // Validaciones requeridas
  if (!full_name || !full_name.trim()) {
    return res.status(400).json({
      success: false,
      error: 'El nombre completo es requerido'
    });
  }

  if (!email || !email.trim()) {
    return res.status(400).json({
      success: false,
      error: 'El correo electrónico es requerido'
    });
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({
      success: false,
      error: 'El formato del correo electrónico no es válido'
    });
  }

  if (!password || password.length < 6) {
    return res.status(400).json({
      success: false,
      error: 'La contraseña debe tener al menos 6 caracteres'
    });
  }

  if (!address || !address.trim()) {
    return res.status(400).json({
      success: false,
      error: 'La dirección es requerida'
    });
  }

  try {
    // Si viene código de referido, validarlo
    let referrer_id = null;
    if (referrer_code && referrer_code.trim()) {
      const referrer = await findCustomerByReferralCode(referrer_code.trim());
      if (!referrer) {
        return res.status(400).json({
          success: false,
          error: 'El código de referido no es válido'
        });
      }
      referrer_id = referrer.id;
    }

    // Registrar cliente
    const customer = await registerCustomer(
      {
        full_name: full_name.trim(),
        email: email.trim(),
        password,
        phone: phone || null,
        birth_date: birth_date || null
      },
      {
        dni: dni || null,
        customer_type: customer_type || 'PERSONA_NATURAL',
        address: address.trim(),
        district: district || null,
        reference: reference || null,
        referrer_id
      }
    );

    // Login automático después del registro (el cliente creó su cuenta desde la App:
    // queda activada desde ahora)
    const user = await findUserByEmail(customer.email);
    const loginInfo = await updateLastLogin(user.id);
    await handleCustomerLogin(user.id, loginInfo, password, PASSWORD_SOURCES.REGISTRO);
    const token = jwt.sign(
      {
        id: user.id,
        email: user.email,
        role_id: user.role_id,
        role_code: user.role_code
      },
      process.env.JWT_SECRET,
      { expiresIn: getTokenExpiry(user.role_code) }
    );

    res.status(201).json({
      success: true,
      message: 'Registro exitoso. ¡Bienvenido a Alo Ganagas!',
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role_id: user.role_id,
        role_name: user.role_name,
        role_code: user.role_code,
        permissions: user.permissions
      },
      customer: {
        id: customer.id,
        referral_code: customer.referral_code
      }
    });

  } catch (error) {
    console.error('Error en registro:', error);

    if (error.message === 'EMAIL_EXISTS') {
      return res.status(400).json({
        success: false,
        error: 'Ya existe una cuenta con ese correo electrónico'
      });
    }

    if (error.message === 'ROL_NOT_FOUND') {
      return res.status(500).json({
        success: false,
        error: 'Error de configuración del sistema'
      });
    }

    res.status(500).json({
      success: false,
      error: 'Error al crear la cuenta. Intenta de nuevo.'
    });
  }
};

/**
 * Validar código de referido
 * GET /api/auth/validate-referrer/:code
 */
const validateReferrerCode = async (req, res) => {
  const { code } = req.params;

  if (!code || !code.trim()) {
    return res.status(400).json({
      success: false,
      error: 'El código es requerido'
    });
  }

  try {
    const referrer = await findCustomerByReferralCode(code.trim());

    if (!referrer) {
      return res.status(404).json({
        success: false,
        error: 'Código de referido no encontrado'
      });
    }

    res.json({
      success: true,
      data: {
        id: referrer.id,
        full_name: referrer.full_name,
        referral_code: referrer.referral_code
      }
    });
  } catch (error) {
    console.error('Error validando código:', error);
    res.status(500).json({
      success: false,
      error: 'Error al validar el código'
    });
  }
};

module.exports = { login, verifyToken, register, validateReferrerCode };
