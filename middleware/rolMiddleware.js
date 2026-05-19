// ============================================================
// ROL MIDDLEWARE - Verificacion de permisos por rol
// Permisos FIJOS en codigo, se configuran por modulo/fase
// ============================================================

/**
 * Middleware para verificar si el usuario tiene uno de los roles permitidos
 * @param  {...string} rolesPermitidos - Lista de roles que pueden acceder
 * @returns {Function} Middleware de Express
 *
 * Uso:
 * router.post('/', verificarToken, verificarRoles('GERENTE', 'BASE'), controller.create);
 */
const verificarRoles = (...rolesPermitidos) => {
  return (req, res, next) => {
    // Verificar que el usuario este autenticado
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'No autenticado'
      });
    }

    // Obtener el rol del usuario (puede venir como role_code o del objeto role)
    const userRole = req.user.role_code || req.user.rol || req.user.role?.code;

    if (!userRole) {
      return res.status(403).json({
        success: false,
        error: 'Rol de usuario no definido'
      });
    }

    // Verificar si el rol del usuario esta en la lista de roles permitidos
    if (!rolesPermitidos.includes(userRole)) {
      return res.status(403).json({
        success: false,
        error: 'No tiene permisos para realizar esta accion',
        required_roles: rolesPermitidos,
        user_role: userRole
      });
    }

    next();
  };
};

/**
 * Middleware para verificar si es GERENTE (acceso total)
 */
const soloGerente = verificarRoles('GERENTE');

/**
 * Middleware para verificar si es GERENTE o BASE (administrativo)
 */
const soloAdmin = verificarRoles('GERENTE', 'BASE');

/**
 * Middleware para verificar si es personal interno (no cliente)
 */
const soloPersonalInterno = verificarRoles('GERENTE', 'BASE', 'REPARTIDOR');

/**
 * Middleware para verificar si es cliente
 */
const soloCliente = verificarRoles('CLIENTE');

// ============================================================
// CONFIGURACION DE PERMISOS POR MODULO
// Se actualiza conforme se construye cada fase
// ============================================================

const PERMISOS_POR_MODULO = {
  // FASE 2: Catalogos Base
  marcas: {
    crear: ['GERENTE', 'BASE'],
    leer: ['GERENTE', 'BASE', 'REPARTIDOR'],
    actualizar: ['GERENTE', 'BASE'],
    eliminar: ['GERENTE']
  },
  almacenes: {
    crear: ['GERENTE', 'BASE'],
    leer: ['GERENTE', 'BASE', 'REPARTIDOR'],
    actualizar: ['GERENTE', 'BASE'],
    eliminar: ['GERENTE']
  },
  proveedores: {
    crear: ['GERENTE', 'BASE'],
    leer: ['GERENTE', 'BASE'],
    actualizar: ['GERENTE', 'BASE'],
    eliminar: ['GERENTE']
  },
  configuracion: {
    crear: ['GERENTE'],
    leer: ['GERENTE', 'BASE'],
    actualizar: ['GERENTE'],
    eliminar: ['GERENTE']
  },

  // FASE 3: Productos
  productos: {
    crear: ['GERENTE', 'BASE'],
    leer: ['GERENTE', 'BASE', 'REPARTIDOR'],
    actualizar: ['GERENTE', 'BASE'],
    eliminar: ['GERENTE']
  },

  // FASE 4: Colaboradores y Asistencias
  colaboradores: {
    crear: ['GERENTE'],
    leer: ['GERENTE', 'BASE'],
    actualizar: ['GERENTE'],
    eliminar: ['GERENTE']
  },
  asistencias: {
    crear: ['GERENTE', 'BASE'],
    leer: ['GERENTE', 'BASE'],
    actualizar: ['GERENTE'],
    eliminar: ['GERENTE']
  },

  // FASE 5: Clientes (se agregara cuando se implemente)
  // clientes: { ... }
};

/**
 * Obtener middleware de permisos para un modulo y accion especifica
 * @param {string} modulo - Nombre del modulo (marcas, almacenes, etc.)
 * @param {string} accion - Accion a realizar (crear, leer, actualizar, eliminar)
 * @returns {Function} Middleware configurado
 *
 * Uso:
 * router.post('/', verificarToken, permisosModulo('marcas', 'crear'), controller.create);
 */
const permisosModulo = (modulo, accion) => {
  const permisos = PERMISOS_POR_MODULO[modulo];

  if (!permisos || !permisos[accion]) {
    // Si no hay configuracion, denegar por defecto
    return (req, res, next) => {
      return res.status(403).json({
        success: false,
        error: `Permisos no configurados para ${modulo}.${accion}`
      });
    };
  }

  return verificarRoles(...permisos[accion]);
};

module.exports = {
  verificarRoles,
  soloGerente,
  soloAdmin,
  soloPersonalInterno,
  soloCliente,
  permisosModulo,
  PERMISOS_POR_MODULO
};
