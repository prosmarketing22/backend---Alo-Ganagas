/**
 * Middleware para verificar el rol del usuario autenticado
 * Debe usarse DESPUÉS del middleware verificarToken
 *
 * Uso: verificarRol('GERENTE') o verificarRol(['GERENTE', 'ADMIN'])
 */
const verificarRol = (rolesPermitidos) => {
  return (req, res, next) => {
    // Verificar que el usuario esté autenticado (viene de verificarToken)
    if (!req.user || !req.user.role_code) {
      return res.status(401).json({
        success: false,
        error: 'Usuario no autenticado'
      });
    }

    // Normalizar rolesPermitidos a array
    const roles = Array.isArray(rolesPermitidos) ? rolesPermitidos : [rolesPermitidos];

    // Verificar si el rol del usuario está en los roles permitidos
    if (!roles.includes(req.user.role_code)) {
      return res.status(403).json({
        success: false,
        error: 'No tienes permisos para acceder a este recurso',
        requiredRoles: roles,
        userRole: req.user.role_code
      });
    }

    // Usuario autorizado
    next();
  };
};

module.exports = verificarRol;
