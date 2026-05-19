const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();

async function main() {
  console.log('========================================');
  console.log('  SEED - ERP ALO GANAGAS SR. PROSPERO  ');
  console.log('  Datos minimos para produccion limpia  ');
  console.log('========================================\n');

  // ============================================
  // 1. ROLES (No gestionables desde el frontend)
  // ============================================
  console.log('1. Creando roles...');

  const rolesData = [
    { name: 'Gerente', code: 'GERENTE', description: 'Administrador general del sistema con acceso completo a todas las funcionalidades.', status: 'active' },
    { name: 'Base', code: 'BASE', description: 'Personal de base/almacen. Gestiona inventario, pedidos y ventas.', status: 'active' },
    { name: 'Repartidor', code: 'REPARTIDOR', description: 'Personal de reparto. Visualiza y gestiona sus entregas asignadas.', status: 'active' },
    { name: 'Cliente', code: 'CLIENTE', description: 'Cliente final. Acceso al portal de clientes para realizar pedidos y ver referidos.', status: 'active' },
  ];

  const createdRoles = {};
  for (const role of rolesData) {
    const created = await prisma.roles.upsert({
      where: { code: role.code },
      update: { name: role.name, description: role.description, status: role.status },
      create: role,
    });
    createdRoles[role.code] = created;
  }
  console.log(`   OK: ${rolesData.length} roles\n`);

  // ============================================
  // 2. USUARIO GERENTE (Bootstrap del sistema)
  // ============================================
  console.log('2. Creando usuario administrador...');

  const passwordHash = await bcrypt.hash('123456', 10);

  const adminUser = await prisma.users.upsert({
    where: { email: 'admin@aloganagas.pe' },
    update: { full_name: 'Administrador General', password: passwordHash, role_id: createdRoles['GERENTE'].id, status: 'active' },
    create: {
      full_name: 'Administrador General',
      email: 'admin@aloganagas.pe',
      phone: '900000000',
      password: passwordHash,
      role_id: createdRoles['GERENTE'].id,
      status: 'active',
    },
  });
  const adminUserId = adminUser.id;
  console.log(`   OK: 1 usuario gerente\n`);

  // ============================================
  // 3. CONFIGURATIONS (Solo se pueden editar desde el frontend, no crear)
  // ============================================
  console.log('3. Creando configuraciones...');

  const configurationsData = [
    { key: 'BONO_PATROCINIO', value: '5.00', description: 'Monto del bono que recibe el patrocinador cuando su referido hace su primera compra' },
    { key: 'BONO_DIEZ_REFERIDOS', value: '10.00', description: 'Monto del bono especial cuando un cliente alcanza 10 referidos activos' },
    { key: 'BONO_CUMPLEANOS', value: '5.00', description: 'Monto del bono de cumpleanos para clientes' },
    { key: 'MINIMO_USO_SALDO', value: '5.00', description: 'Monto minimo en soles que debe tener el cliente para usar su saldo GANAGAS' },
    { key: 'BONO_LEALTAD', value: '0.00', description: 'Monto del bono de lealtad por compras recurrentes' },
    { key: 'PURCHASES_FOR_MAINTENANCE', value: '12', description: 'Cantidad de compras requeridas para acceder al mantenimiento de cocina gratis' },
  ];

  for (const config of configurationsData) {
    await prisma.configurations.upsert({
      where: { key: config.key },
      update: { value: config.value, description: config.description, status: 'active', user_id_modification: adminUserId, date_time_modification: new Date() },
      create: { key: config.key, value: config.value, description: config.description, status: 'active', user_id_registration: adminUserId },
    });
  }
  console.log(`   OK: ${configurationsData.length} configuraciones\n`);

  // ============================================
  // 4. PAYMENT_METHOD_CONFIGS (Solo se configuran desde el frontend, no se crean tipos nuevos)
  // ============================================
  console.log('4. Creando metodos de pago...');

  const paymentMethodsData = [
    { method_type: 'YAPE', is_active: true, display_order: 1 },
    { method_type: 'PLIN', is_active: true, display_order: 2 },
    { method_type: 'TRANSFERENCIA', is_active: true, display_order: 3 },
    { method_type: 'VALE_FISE', is_active: true, display_order: 4 },
  ];

  for (const pm of paymentMethodsData) {
    await prisma.payment_method_configs.upsert({
      where: { method_type: pm.method_type },
      update: { is_active: pm.is_active, display_order: pm.display_order, status: 'active', user_id_modification: adminUserId, date_time_modification: new Date() },
      create: { method_type: pm.method_type, is_active: pm.is_active, display_order: pm.display_order, status: 'active', user_id_registration: adminUserId },
    });
  }
  console.log(`   OK: ${paymentMethodsData.length} metodos de pago\n`);

  // ============================================
  // 5. WAREHOUSE PRINCIPAL (Indispensable para productos, pedidos e inventario)
  // ============================================
  console.log('5. Creando almacen principal...');

  await prisma.warehouses.upsert({
    where: { id: 1 },
    update: { name: 'Almacen Principal', address: 'Direccion del almacen principal', is_main: true, status: 'active' },
    create: { name: 'Almacen Principal', address: 'Direccion del almacen principal', is_main: true, status: 'active', user_id_registration: adminUserId },
  });
  console.log(`   OK: 1 almacen\n`);

  // ============================================
  // 6. MEASUREMENT_UNITS (No tienen pagina de gestion en el frontend)
  // ============================================
  console.log('6. Creando unidades de medida...');

  const measurementUnitsData = [
    { code: 'UNIDAD', name: 'Unidad', abbreviation: 'und', description: 'Unidad individual (valvulas, reguladores, etc.)', is_active: true, allows_decimals: false },
    { code: 'METRO', name: 'Metro', abbreviation: 'm', description: 'Metro lineal (mangueras, cables, etc.)', is_active: true, allows_decimals: true },
    { code: 'KILOGRAMO', name: 'Kilogramo', abbreviation: 'kg', description: 'Peso en kilogramos', is_active: true, allows_decimals: true },
    { code: 'LITRO', name: 'Litro', abbreviation: 'L', description: 'Volumen en litros', is_active: true, allows_decimals: true },
    { code: 'CAJA', name: 'Caja', abbreviation: 'cja', description: 'Caja de productos', is_active: true, allows_decimals: false },
    { code: 'PAQUETE', name: 'Paquete', abbreviation: 'paq', description: 'Paquete de productos', is_active: true, allows_decimals: false },
    { code: 'ROLLO', name: 'Rollo', abbreviation: 'rll', description: 'Rollo (mangueras, cintas, etc.)', is_active: true, allows_decimals: false },
    { code: 'PAR', name: 'Par', abbreviation: 'par', description: 'Par de elementos', is_active: true, allows_decimals: false },
    { code: 'JUEGO', name: 'Juego', abbreviation: 'jgo', description: 'Juego o set de elementos', is_active: true, allows_decimals: false },
    { code: 'PIEZA', name: 'Pieza', abbreviation: 'pza', description: 'Pieza individual', is_active: true, allows_decimals: false },
  ];

  for (const unit of measurementUnitsData) {
    await prisma.measurement_units.upsert({
      where: { code: unit.code },
      update: { name: unit.name, abbreviation: unit.abbreviation, description: unit.description, is_active: unit.is_active, allows_decimals: unit.allows_decimals },
      create: unit,
    });
  }
  console.log(`   OK: ${measurementUnitsData.length} unidades de medida\n`);

  // ============================================
  // 7. PERMISSIONS (No gestionables desde el frontend)
  // ============================================
  console.log('7. Creando permisos...');

  const permissionsData = [
    // ADMINISTRADOR
    { module: 'administrator', name: 'Dashboard Administrador', code: 'administrator.dashboard', description: 'Acceso al dashboard principal del administrador' },
    { module: 'administrator', name: 'Gestion de Usuarios', code: 'administrator.users', description: 'Administracion completa de usuarios del sistema' },
    { module: 'administrator', name: 'Gestion de Roles', code: 'administrator.roles', description: 'Administracion de roles y permisos' },
    { module: 'administrator', name: 'Configuracion del Sistema', code: 'administrator.settings', description: 'Configuracion general del sistema' },
    { module: 'administrator', name: 'Reportes Generales', code: 'administrator.reports', description: 'Acceso a todos los reportes del sistema' },
    { module: 'administrator', name: 'Auditoria', code: 'administrator.audit', description: 'Visualizacion de logs y auditoria del sistema' },
    // INVENTARIO
    { module: 'inventory', name: 'Dashboard Inventario', code: 'inventory.dashboard', description: 'Vista general del inventario' },
    { module: 'inventory', name: 'Gestion de Productos', code: 'inventory.products', description: 'Administracion de productos (balones, accesorios, bidones)' },
    { module: 'inventory', name: 'Gestion de Marcas', code: 'inventory.brands', description: 'Administracion de marcas de productos' },
    { module: 'inventory', name: 'Stock de Balones', code: 'inventory.balloons', description: 'Control de balones llenos y vacios' },
    { module: 'inventory', name: 'Gestion de Almacenes', code: 'inventory.warehouses', description: 'Administracion de almacenes' },
    { module: 'inventory', name: 'Transferencias', code: 'inventory.transfers', description: 'Transferencias entre almacenes' },
    { module: 'inventory', name: 'Historial de Movimientos', code: 'inventory.movements', description: 'Historial de movimientos de inventario' },
    // VENTAS
    { module: 'sales', name: 'Dashboard Ventas', code: 'sales.dashboard', description: 'Vista general de ventas' },
    { module: 'sales', name: 'Registrar Venta', code: 'sales.create', description: 'Crear nuevas ventas' },
    { module: 'sales', name: 'Historial de Ventas', code: 'sales.history', description: 'Ver historial de ventas' },
    { module: 'sales', name: 'Gestion de Precios', code: 'sales.prices', description: 'Administracion de precios de productos' },
    // PEDIDOS
    { module: 'orders', name: 'Dashboard Pedidos', code: 'orders.dashboard', description: 'Vista general de pedidos' },
    { module: 'orders', name: 'Crear Pedidos', code: 'orders.create', description: 'Permite crear nuevos pedidos' },
    { module: 'orders', name: 'Lista de Pedidos', code: 'orders.list', description: 'Ver lista de pedidos' },
    { module: 'orders', name: 'Asignar Repartidor', code: 'orders.assign', description: 'Permite asignar repartidor a pedidos' },
    { module: 'orders', name: 'Seguimiento de Pedidos', code: 'orders.tracking', description: 'Seguimiento del estado de pedidos' },
    { module: 'orders', name: 'Ver Pedidos', code: 'orders.read', description: 'Permite ver la lista y detalle de pedidos' },
    { module: 'orders', name: 'Editar Pedidos', code: 'orders.update', description: 'Permite modificar pedidos existentes' },
    { module: 'orders', name: 'Eliminar Pedidos', code: 'orders.delete', description: 'Permite eliminar pedidos' },
    { module: 'orders', name: 'Confirmar Pedidos', code: 'orders.confirm', description: 'Permite confirmar pedidos pendientes' },
    { module: 'orders', name: 'Marcar En Camino', code: 'orders.transit', description: 'Permite marcar pedido en camino' },
    { module: 'orders', name: 'Entregar Pedidos', code: 'orders.deliver', description: 'Permite marcar pedido como entregado' },
    { module: 'orders', name: 'Cancelar Pedidos', code: 'orders.cancel', description: 'Permite cancelar pedidos' },
    // CLIENTES
    { module: 'clients', name: 'Dashboard Clientes', code: 'clients.dashboard', description: 'Vista general de clientes' },
    { module: 'clients', name: 'Gestion de Clientes', code: 'clients.manage', description: 'Administracion de clientes' },
    { module: 'clients', name: 'Historial de Cliente', code: 'clients.history', description: 'Ver historial de compras de clientes' },
    { module: 'clients', name: 'Credito de Clientes', code: 'clients.credit', description: 'Gestion de credito de clientes' },
    { module: 'clients', name: 'Niveles de Fidelidad', code: 'clients.loyalty', description: 'Gestion de niveles de fidelidad' },
    // REFERIDOS
    { module: 'referrals', name: 'Dashboard Referidos', code: 'referrals.dashboard', description: 'Vista general del sistema de referidos' },
    { module: 'referrals', name: 'Mis Referidos', code: 'referrals.my_referrals', description: 'Ver mis referidos' },
    { module: 'referrals', name: 'Bonificaciones', code: 'referrals.bonuses', description: 'Ver y gestionar bonificaciones' },
    { module: 'referrals', name: 'Configuracion Referidos', code: 'referrals.settings', description: 'Configurar sistema de referidos' },
    // DELIVERY
    { module: 'delivery', name: 'Dashboard Repartidor', code: 'delivery.dashboard', description: 'Vista principal del repartidor' },
    { module: 'delivery', name: 'Mis Pedidos Asignados', code: 'delivery.my_orders', description: 'Lista de pedidos asignados' },
    { module: 'delivery', name: 'Actualizar Estado Pedido', code: 'delivery.update_status', description: 'Actualizar estado de entrega' },
    { module: 'delivery', name: 'Historial de Entregas', code: 'delivery.history', description: 'Ver historial de entregas realizadas' },
    // CUSTOMER
    { module: 'customer', name: 'Dashboard Cliente', code: 'customer.dashboard', description: 'Panel principal del cliente' },
    { module: 'customer', name: 'Realizar Pedido', code: 'customer.order', description: 'Realizar nuevos pedidos' },
    { module: 'customer', name: 'Mis Pedidos', code: 'customer.my_orders', description: 'Ver mis pedidos' },
    { module: 'customer', name: 'Mi Historial', code: 'customer.history', description: 'Ver historial de compras' },
    { module: 'customer', name: 'Mis Referidos', code: 'customer.referrals', description: 'Ver y gestionar mis referidos' },
    { module: 'customer', name: 'Mis Bonificaciones', code: 'customer.bonuses', description: 'Ver mis bonificaciones ganadas' },
    { module: 'customer', name: 'Mi Perfil', code: 'customer.profile', description: 'Gestionar perfil y direcciones' },
    { module: 'customer', name: 'Solicitar Mantenimiento', code: 'customer.maintenance', description: 'Solicitar mantenimiento de balon' },
    { module: 'customer', name: 'Notificaciones', code: 'customer.notifications', description: 'Ver notificaciones' },
    // MANTENIMIENTO
    { module: 'maintenance', name: 'Dashboard Mantenimiento', code: 'maintenance.dashboard', description: 'Vista general de mantenimientos' },
    { module: 'maintenance', name: 'Solicitudes Pendientes', code: 'maintenance.pending', description: 'Ver solicitudes de mantenimiento pendientes' },
    { module: 'maintenance', name: 'Historial Mantenimientos', code: 'maintenance.history', description: 'Historial de mantenimientos realizados' },
    { module: 'maintenance', name: 'Configuracion', code: 'maintenance.settings', description: 'Configurar parametros de mantenimiento' },
    // FINANZAS
    { module: 'finance', name: 'Dashboard Finanzas', code: 'finance.dashboard', description: 'Vista general de finanzas' },
    { module: 'finance', name: 'Caja Diaria', code: 'finance.daily_cash', description: 'Control de caja diaria' },
    { module: 'finance', name: 'Cuentas por Cobrar', code: 'finance.receivables', description: 'Gestion de cuentas por cobrar' },
    { module: 'finance', name: 'Reportes Financieros', code: 'finance.reports', description: 'Reportes financieros' },
    // CLIENTES CRUD
    { module: 'CLIENTES', name: 'Ver Clientes', code: 'CLIENTES_READ', description: 'Permiso para ver la lista de clientes' },
    { module: 'CLIENTES', name: 'Crear Clientes', code: 'CLIENTES_CREATE', description: 'Permiso para crear nuevos clientes' },
    { module: 'CLIENTES', name: 'Editar Clientes', code: 'CLIENTES_UPDATE', description: 'Permiso para editar clientes' },
    { module: 'CLIENTES', name: 'Eliminar Clientes', code: 'CLIENTES_DELETE', description: 'Permiso para eliminar clientes' },
    { module: 'CLIENTES', name: 'Ver Referidos', code: 'CLIENTES_REFERIDOS_READ', description: 'Permiso para ver referidos de un cliente' },
    { module: 'CLIENTES', name: 'Gestionar Precios Especiales', code: 'CLIENTES_PRECIOS_MANAGE', description: 'Permiso para gestionar precios especiales' },
    { module: 'CLIENTES', name: 'Cambiar Nivel Lealtad', code: 'CLIENTES_NIVEL_UPDATE', description: 'Permiso para cambiar nivel de lealtad' },
    { module: 'CLIENTES', name: 'Registrar Mantenimiento', code: 'CLIENTES_MANTENIMIENTO_REGISTER', description: 'Permiso para registrar mantenimiento realizado' },
    // ESCALAS BONO
    { module: 'ESCALAS_BONO', name: 'Ver Escalas Bono', code: 'ESCALAS_BONO_READ', description: 'Permiso para ver escalas de bonos' },
    { module: 'ESCALAS_BONO', name: 'Gestionar Escalas Bono', code: 'ESCALAS_BONO_MANAGE', description: 'Permiso para gestionar escalas de bonos' },
    // LOANS
    { module: 'loans', name: 'Ver Prestamos', code: 'LOANS_VIEW', description: 'Permite ver la lista de prestamos de envases' },
    { module: 'loans', name: 'Crear Prestamo', code: 'LOANS_CREATE', description: 'Permite registrar nuevos prestamos de envases' },
    { module: 'loans', name: 'Registrar Devolucion', code: 'LOANS_RETURN', description: 'Permite registrar devoluciones de prestamos' },
    { module: 'loans', name: 'Ver Resumen Prestamos', code: 'LOANS_SUMMARY', description: 'Permite ver el resumen de prestamos' },
    // PORTAL
    { module: 'portal', name: 'Ver resumen de cuenta', code: 'portal.summary', description: 'Ver resumen del portal cliente' },
    { module: 'portal', name: 'Hacer pedido', code: 'portal.create_order', description: 'Crear pedido desde portal' },
    { module: 'portal', name: 'Ver mis pedidos', code: 'portal.orders', description: 'Ver historial de pedidos' },
    { module: 'portal', name: 'Ver mis envases', code: 'portal.loans', description: 'Ver envases prestados' },
    { module: 'portal', name: 'Ver mi saldo GANAGAS', code: 'portal.ganagas', description: 'Ver saldo y movimientos GANAGAS' },
    { module: 'portal', name: 'Ver mis referidos', code: 'portal.referrals', description: 'Ver lista de referidos' },
    { module: 'portal', name: 'Editar perfil', code: 'portal.profile', description: 'Editar datos personales' },
    { module: 'portal', name: 'Solicitar mantenimiento', code: 'portal.maintenance', description: 'Solicitar mantenimiento gratuito' },
    { module: 'portal', name: 'Ver dashboard del portal', code: 'portal.dashboard', description: 'Permite ver el dashboard principal del portal cliente' },
    { module: 'portal', name: 'Ver catalogo de productos', code: 'portal.products', description: 'Permite ver el catalogo de productos y hacer pedidos' },
    { module: 'portal', name: 'Ver historial de pedidos', code: 'portal.history', description: 'Permite ver historial de pedidos entregados y anteriores' },
    { module: 'portal', name: 'Ver documentos OSINERGMIN', code: 'portal.osinergmin', description: 'Permite ver y previsualizar documentos OSINERGMIN publicados' },
    // NOTIFICATIONS
    { module: 'notifications', name: 'Ver notificaciones', code: 'notifications.read', description: 'Ver lista de notificaciones' },
    { module: 'notifications', name: 'Marcar como leida', code: 'notifications.update', description: 'Marcar notificaciones como leidas' },
    { module: 'notifications', name: 'Eliminar notificacion', code: 'notifications.delete', description: 'Eliminar notificaciones' },
    { module: 'notifications', name: 'Enviar notificacion', code: 'notifications.create', description: 'Crear/Enviar notificaciones (admin)' },
    // BASE
    { module: 'base', name: 'Ver Dashboard', code: 'base.dashboard', description: 'Acceso al panel de resumen del operador' },
    { module: 'base', name: 'Ver Estadisticas', code: 'base.dashboard.stats', description: 'Ver estadisticas del dia' },
    { module: 'base', name: 'Ver Pedidos Pendientes', code: 'base.dashboard.pending', description: 'Ver widget de pedidos pendientes' },
    { module: 'base', name: 'Ver Estado Repartidores', code: 'base.dashboard.deliverers', description: 'Ver estado de repartidores' },
    { module: 'base', name: 'Ver Stock', code: 'base.dashboard.stock', description: 'Ver stock del almacen principal' },
    { module: 'base', name: 'Ver Clientes', code: 'base.customers.view', description: 'Visualizar listado de clientes' },
    { module: 'base', name: 'Crear Clientes', code: 'base.customers.create', description: 'Registrar nuevos clientes' },
    { module: 'base', name: 'Editar Clientes', code: 'base.customers.edit', description: 'Modificar informacion de clientes' },
    { module: 'base', name: 'Eliminar Clientes', code: 'base.customers.delete', description: 'Eliminar clientes del sistema' },
    { module: 'base', name: 'Ver Referidos', code: 'base.customers.referrals', description: 'Ver referidos de un cliente' },
    { module: 'base', name: 'Gestionar Precios Especiales', code: 'base.customers.prices', description: 'Gestionar precios especiales por cliente' },
    { module: 'base', name: 'Ver Historial Cliente', code: 'base.customers.history', description: 'Ver historial de compras del cliente' },
    { module: 'base', name: 'Ver Pedidos', code: 'base.orders.view', description: 'Visualizar listado de pedidos' },
    { module: 'base', name: 'Crear Pedidos', code: 'base.orders.create', description: 'Registrar nuevos pedidos' },
    { module: 'base', name: 'Editar Pedidos', code: 'base.orders.edit', description: 'Modificar informacion de pedidos' },
    { module: 'base', name: 'Asignar Repartidor', code: 'base.orders.assign', description: 'Asignar repartidor a pedidos' },
    { module: 'base', name: 'Cambiar Estado Pedido', code: 'base.orders.status', description: 'Cambiar estado de pedidos' },
    { module: 'base', name: 'Confirmar Pedidos', code: 'base.orders.confirm', description: 'Confirmar pedidos pendientes' },
    { module: 'base', name: 'Cancelar Pedidos', code: 'base.orders.cancel', description: 'Cancelar pedidos' },
    { module: 'base', name: 'Ver Detalle Pedido', code: 'base.orders.detail', description: 'Ver detalle completo de un pedido' },
    { module: 'base', name: 'Ver Historial Ventas', code: 'base.sales.view', description: 'Ver historial de ventas completadas' },
    { module: 'base', name: 'Exportar Ventas', code: 'base.sales.export', description: 'Exportar datos de ventas' },
    { module: 'base', name: 'Ver Detalle Venta', code: 'base.sales.detail', description: 'Ver detalle de una venta completada' },
    { module: 'base', name: 'Ver Resumen Cobros', code: 'base.sales.summary', description: 'Ver resumen de cobros por periodo' },
    { module: 'base', name: 'Ver Mantenimiento', code: 'base.maintenance.view', description: 'Ver solicitudes de mantenimiento' },
    { module: 'base', name: 'Crear Solicitud Mantenimiento', code: 'base.maintenance.create', description: 'Crear solicitud de mantenimiento' },
    { module: 'base', name: 'Programar Visita', code: 'base.maintenance.schedule', description: 'Programar visitas de mantenimiento' },
    { module: 'base', name: 'Registrar Servicio', code: 'base.maintenance.service', description: 'Registrar servicio de mantenimiento realizado' },
    { module: 'base', name: 'Editar Mantenimiento', code: 'base.maintenance.edit', description: 'Modificar solicitudes o visitas' },
    { module: 'base', name: 'Cancelar Mantenimiento', code: 'base.maintenance.cancel', description: 'Cancelar solicitud o visita' },
    { module: 'base', name: 'Ver Historial Mantenimiento', code: 'base.maintenance.history', description: 'Ver historial de servicios realizados' },
    { module: 'base', name: 'Ver Almacenes', code: 'base.warehouses.view', description: 'Visualizar listado de almacenes' },
    // REPARTIDOR
    { module: 'repartidor', name: 'Ver Dashboard', code: 'repartidor.dashboard', description: 'Acceso al panel principal del repartidor' },
    { module: 'repartidor', name: 'Ver Resumen', code: 'repartidor.summary', description: 'Ver resumen del dia (contadores)' },
    { module: 'repartidor', name: 'Ver Mis Pedidos', code: 'repartidor.orders.view', description: 'Ver pedidos asignados al repartidor' },
    { module: 'repartidor', name: 'Ver Detalle Pedido', code: 'repartidor.orders.detail', description: 'Ver detalle completo del pedido' },
    { module: 'repartidor', name: 'Marcar En Camino', code: 'repartidor.orders.transit', description: 'Cambiar estado del pedido a EN_CAMINO' },
    { module: 'repartidor', name: 'Marcar Entregado', code: 'repartidor.orders.deliver', description: 'Completar la entrega del pedido' },
    { module: 'repartidor', name: 'Ver Balones Prestados', code: 'repartidor.loans.view', description: 'Ver lista de prestamos pendientes de devolucion' },
    { module: 'repartidor', name: 'Buscar Prestamos', code: 'repartidor.loans.search', description: 'Buscar prestamos por nombre o telefono de cliente' },
    { module: 'repartidor', name: 'Registrar Devolucion', code: 'repartidor.loans.return', description: 'Registrar devolucion de balones prestados' },
    { module: 'repartidor', name: 'Ver Mis Mantenimientos', code: 'repartidor.maintenance.view', description: 'Ver mantenimientos asignados como tecnico' },
    { module: 'repartidor', name: 'Ver Detalle Mantenimiento', code: 'repartidor.maintenance.detail', description: 'Ver detalle completo del mantenimiento' },
    { module: 'repartidor', name: 'Registrar Servicio', code: 'repartidor.maintenance.service', description: 'Registrar servicio de mantenimiento realizado' },
    // OSINERGMIN
    { module: 'osinergmin', name: 'Administrar documentos OSINERGMIN', code: 'osinergmin.manage', description: 'Permite subir, editar, publicar y eliminar documentos OSINERGMIN' },
    // CONFIGURACION
    { module: 'CONFIGURACION', name: 'Metodos de Pago', code: 'payment_methods_config', description: 'Configurar metodos de pago (Yape, Plin, Transferencias, Vale FISE)' },
    // DASHBOARD GERENTE
    { module: 'dashboard', name: 'Ver Dashboard Gerente', code: 'dashboard.view', description: 'Acceso al dashboard del gerente' },
    { module: 'dashboard', name: 'Ver Estadisticas Ventas', code: 'dashboard.sales_stats', description: 'Ver estadisticas de ventas en el dashboard' },
    { module: 'dashboard', name: 'Ver Estadisticas Clientes', code: 'dashboard.customer_stats', description: 'Ver estadisticas de clientes en el dashboard' },
    { module: 'dashboard', name: 'Ver Estadisticas Inventario', code: 'dashboard.inventory_stats', description: 'Ver estadisticas de inventario en el dashboard' },
    { module: 'dashboard', name: 'Ver Estadisticas Repartidores', code: 'dashboard.delivery_stats', description: 'Ver estadisticas de repartidores en el dashboard' },
    // REPORTS
    { module: 'reports', name: 'Reportes de Utilidad', code: 'reports.profit', description: 'Ver reportes de utilidad por producto' },
  ];

  for (const perm of permissionsData) {
    await prisma.permissions.upsert({
      where: { code: perm.code },
      update: { module: perm.module, name: perm.name, description: perm.description, status: 'active', user_id_modification: adminUserId, date_time_modification: new Date() },
      create: { module: perm.module, name: perm.name, code: perm.code, description: perm.description, status: 'active', user_id_registration: adminUserId },
    });
  }
  console.log(`   OK: ${permissionsData.length} permisos\n`);

  // ============================================
  // 8. ROLES_PERMISSIONS (No gestionables desde el frontend)
  // ============================================
  console.log('8. Asignando permisos a roles...');

  const allPermissions = await prisma.permissions.findMany();
  const allRoles = await prisma.roles.findMany();

  const getRoleId = (code) => allRoles.find(r => r.code === code)?.id;
  const getPermissionId = (code) => allPermissions.find(p => p.code === code)?.id;

  const rolesPermissionsData = [];

  // GERENTE: Todos los permisos
  const gerenteRoleId = getRoleId('GERENTE');
  if (gerenteRoleId) {
    allPermissions.forEach(permission => {
      rolesPermissionsData.push({
        role_id: gerenteRoleId,
        permission_id: permission.id,
        can_create: true, can_read: true, can_update: true, can_delete: true,
        status: 'active', user_id_registration: adminUserId,
      });
    });
  }

  // BASE: Permisos de operador
  const baseRoleId = getRoleId('BASE');
  const basePermissionCodes = [
    'inventory.dashboard', 'inventory.products', 'inventory.brands', 'inventory.balloons',
    'inventory.warehouses', 'inventory.transfers', 'inventory.movements',
    'sales.dashboard', 'sales.create', 'sales.history', 'sales.prices',
    'orders.dashboard', 'orders.create', 'orders.list', 'orders.assign', 'orders.tracking',
    'orders.read', 'orders.update', 'orders.confirm', 'orders.transit', 'orders.deliver', 'orders.cancel',
    'clients.dashboard', 'clients.manage', 'clients.history',
    'maintenance.dashboard', 'maintenance.pending',
    'CLIENTES_READ', 'CLIENTES_CREATE', 'CLIENTES_UPDATE', 'CLIENTES_REFERIDOS_READ',
    'CLIENTES_PRECIOS_MANAGE', 'CLIENTES_NIVEL_UPDATE', 'CLIENTES_MANTENIMIENTO_REGISTER',
    'ESCALAS_BONO_READ', 'ESCALAS_BONO_MANAGE',
    'LOANS_VIEW', 'LOANS_CREATE', 'LOANS_RETURN', 'LOANS_SUMMARY',
    'notifications.read', 'notifications.update', 'notifications.create',
    'base.dashboard', 'base.dashboard.stats', 'base.dashboard.pending', 'base.dashboard.deliverers', 'base.dashboard.stock',
    'base.customers.view', 'base.customers.create', 'base.customers.edit', 'base.customers.referrals',
    'base.customers.prices', 'base.customers.history',
    'base.orders.view', 'base.orders.create', 'base.orders.edit', 'base.orders.assign',
    'base.orders.status', 'base.orders.confirm', 'base.orders.cancel', 'base.orders.detail',
    'base.sales.view', 'base.sales.export', 'base.sales.detail', 'base.sales.summary',
    'base.maintenance.view', 'base.maintenance.create', 'base.maintenance.schedule',
    'base.maintenance.service', 'base.maintenance.edit', 'base.maintenance.cancel', 'base.maintenance.history',
    'base.warehouses.view', 'osinergmin.manage', 'payment_methods_config',
  ];

  if (baseRoleId) {
    basePermissionCodes.forEach(code => {
      const permId = getPermissionId(code);
      if (permId) {
        rolesPermissionsData.push({
          role_id: baseRoleId, permission_id: permId,
          can_create: true, can_read: true, can_update: true, can_delete: false,
          status: 'active', user_id_registration: adminUserId,
        });
      }
    });
  }

  // REPARTIDOR
  const repartidorRoleId = getRoleId('REPARTIDOR');
  const repartidorPermissionCodes = [
    'delivery.dashboard', 'delivery.my_orders', 'delivery.update_status', 'delivery.history',
    'orders.read', 'orders.transit', 'orders.deliver',
    'LOANS_VIEW', 'LOANS_RETURN',
    'notifications.read', 'notifications.update',
    'repartidor.dashboard', 'repartidor.summary',
    'repartidor.orders.view', 'repartidor.orders.detail', 'repartidor.orders.transit', 'repartidor.orders.deliver',
    'repartidor.loans.view', 'repartidor.loans.search', 'repartidor.loans.return',
    'repartidor.maintenance.view', 'repartidor.maintenance.detail', 'repartidor.maintenance.service',
  ];

  if (repartidorRoleId) {
    repartidorPermissionCodes.forEach(code => {
      const permId = getPermissionId(code);
      if (permId) {
        rolesPermissionsData.push({
          role_id: repartidorRoleId, permission_id: permId,
          can_create: false, can_read: true, can_update: true, can_delete: false,
          status: 'active', user_id_registration: adminUserId,
        });
      }
    });
  }

  // CLIENTE
  const clienteRoleId = getRoleId('CLIENTE');
  const clientePermissionCodes = [
    'customer.dashboard', 'customer.order', 'customer.my_orders', 'customer.history',
    'customer.referrals', 'customer.bonuses', 'customer.profile', 'customer.maintenance', 'customer.notifications',
    'portal.summary', 'portal.create_order', 'portal.orders', 'portal.loans', 'portal.ganagas',
    'portal.referrals', 'portal.profile', 'portal.maintenance', 'portal.dashboard', 'portal.products',
    'portal.history', 'portal.osinergmin',
    'notifications.read', 'notifications.update',
  ];

  if (clienteRoleId) {
    clientePermissionCodes.forEach(code => {
      const permId = getPermissionId(code);
      if (permId) {
        rolesPermissionsData.push({
          role_id: clienteRoleId, permission_id: permId,
          can_create: code.includes('order') || code.includes('maintenance'),
          can_read: true,
          can_update: code.includes('profile') || code.includes('notifications'),
          can_delete: false,
          status: 'active', user_id_registration: adminUserId,
        });
      }
    });
  }

  let assignedCount = 0;
  for (const rp of rolesPermissionsData) {
    await prisma.roles_permissions.upsert({
      where: { role_id_permission_id: { role_id: rp.role_id, permission_id: rp.permission_id } },
      update: { can_create: rp.can_create, can_read: rp.can_read, can_update: rp.can_update, can_delete: rp.can_delete, status: rp.status, user_id_modification: adminUserId, date_time_modification: new Date() },
      create: rp,
    });
    assignedCount++;
  }
  console.log(`   OK: ${assignedCount} asignaciones rol-permiso\n`);

  // ============================================
  // RESUMEN FINAL
  // ============================================
  const finalCounts = {
    roles: await prisma.roles.count(),
    users: await prisma.users.count(),
    configurations: await prisma.configurations.count(),
    paymentMethods: await prisma.payment_method_configs.count(),
    warehouses: await prisma.warehouses.count(),
    measurementUnits: await prisma.measurement_units.count(),
    permissions: await prisma.permissions.count(),
    rolesPermissions: await prisma.roles_permissions.count(),
  };

  console.log('========================================');
  console.log('  SEED COMPLETADO EXITOSAMENTE');
  console.log('========================================\n');
  console.log('RESUMEN DE DATOS:');
  console.log(`   - Roles:              ${finalCounts.roles}`);
  console.log(`   - Usuarios:           ${finalCounts.users}`);
  console.log(`   - Configuraciones:    ${finalCounts.configurations}`);
  console.log(`   - Metodos de pago:    ${finalCounts.paymentMethods}`);
  console.log(`   - Almacenes:          ${finalCounts.warehouses}`);
  console.log(`   - Unidades medida:    ${finalCounts.measurementUnits}`);
  console.log(`   - Permisos:           ${finalCounts.permissions}`);
  console.log(`   - Roles-Permisos:     ${finalCounts.rolesPermissions}\n`);

  console.log('ACCESO ADMINISTRADOR:');
  console.log('----------------------------------------');
  console.log('| EMAIL                  | PASS   |');
  console.log('|------------------------|--------|');
  console.log('| admin@aloganagas.pe    | 123456 |');
  console.log('----------------------------------------');
  console.log('\nIMPORTANTE: Cambie la contrasena del administrador despues del primer inicio de sesion.\n');
}

main()
  .catch((e) => {
    console.error('ERROR en el seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
