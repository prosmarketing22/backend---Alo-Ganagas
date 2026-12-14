const repartidorModel = require('../models/repartidorModel');
const deliveryHistoryModel = require('../models/deliveryHistoryModel');
const inventoryModel = require('../models/inventoryModel');

/**
 * Obtener resumen del día del repartidor
 * GET /api/repartidor/summary
 */
const getSummary = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { date } = req.query;

    const summary = await repartidorModel.getDailySummary(userId, date);
    res.json({ success: true, data: summary });
  } catch (error) {
    console.error('Error en getSummary repartidor:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener préstamos pendientes
 * GET /api/repartidor/loans/pending
 */
const getPendingLoans = async (req, res) => {
  try {
    const loans = await repartidorModel.getPendingLoans();
    res.json({ success: true, data: loans });
  } catch (error) {
    console.error('Error en getPendingLoans:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Buscar préstamos por término
 * GET /api/repartidor/loans/search?q=termino
 */
const searchLoans = async (req, res) => {
  try {
    const { q } = req.query;

    if (!q || q.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'El término de búsqueda debe tener al menos 2 caracteres'
      });
    }

    const loans = await repartidorModel.searchLoans(q.trim());
    res.json({ success: true, data: loans });
  } catch (error) {
    console.error('Error en searchLoans:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener almacenes activos para devolución
 * GET /api/repartidor/warehouses
 */
const getActiveWarehouses = async (req, res) => {
  try {
    const warehouses = await repartidorModel.getActiveWarehouses();
    res.json({ success: true, data: warehouses });
  } catch (error) {
    console.error('Error en getActiveWarehouses:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Registrar devolución de préstamos
 * POST /api/repartidor/loans/return
 * Body: { customer_id, warehouse_id, returns: [{product_id, quantity_returned}], notes }
 */
const registerReturn = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { customer_id, warehouse_id, returns, notes } = req.body;

    if (!customer_id) {
      return res.status(400).json({
        success: false,
        message: 'Debe especificar el ID del cliente'
      });
    }

    if (!returns || !Array.isArray(returns) || returns.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Debe especificar los productos a devolver'
      });
    }

    const result = await repartidorModel.registerLoanReturn(
      customer_id,
      returns,
      notes,
      userId,
      warehouse_id || null
    );

    res.json({
      success: true,
      message: result.message,
      data: result.returned_items
    });
  } catch (error) {
    console.error('Error en registerReturn:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener historial de préstamos de un cliente
 * GET /api/repartidor/loans/customer/:customerId/history
 */
const getCustomerLoanHistory = async (req, res) => {
  try {
    const { customerId } = req.params;
    const { limit } = req.query;

    const history = await repartidorModel.getCustomerLoanHistory(
      customerId,
      limit ? parseInt(limit) : 20
    );

    res.json({ success: true, data: history });
  } catch (error) {
    console.error('Error en getCustomerLoanHistory:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mantenimientos programados del técnico
 * GET /api/repartidor/maintenance/my-schedules?date=YYYY-MM-DD
 */
const getMySchedules = async (req, res) => {
  try {
    const technicianId = req.user?.id;
    const { date } = req.query;

    const schedules = await repartidorModel.getMySchedules(technicianId, date);
    res.json({ success: true, data: schedules });
  } catch (error) {
    console.error('Error en getMySchedules:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Iniciar servicio de mantenimiento
 * PUT /api/repartidor/maintenance/:id/start
 */
const startService = async (req, res) => {
  try {
    const { id } = req.params;
    const technicianId = req.user?.id;

    const result = await repartidorModel.startService(id, technicianId);
    res.json({ success: true, message: result.message, data: { service_id: result.service_id } });
  } catch (error) {
    console.error('Error en startService:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Completar servicio de mantenimiento
 * POST /api/repartidor/maintenance/:id/complete
 * Body: { observations, parts_used, photos, customer_signature, service_rating }
 */
const completeService = async (req, res) => {
  try {
    const { id } = req.params;
    const technicianId = req.user?.id;
    const serviceData = req.body;

    const result = await repartidorModel.completeService(id, technicianId, serviceData);
    res.json({
      success: true,
      message: result.message,
      data: {
        service_id: result.service_id,
        duration_minutes: result.duration_minutes
      }
    });
  } catch (error) {
    console.error('Error en completeService:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Obtener mantenimientos disponibles para autoasignacion
 * GET /api/repartidor/maintenance/available
 */
const getAvailableSchedules = async (req, res) => {
  try {
    const schedules = await repartidorModel.getAvailableSchedules();
    res.json({ success: true, data: schedules });
  } catch (error) {
    console.error('Error en getAvailableSchedules:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Autoasignacion de mantenimiento por repartidor
 * PUT /api/repartidor/maintenance/:id/self-assign
 */
const selfAssignSchedule = async (req, res) => {
  try {
    const { id } = req.params;
    const technicianId = req.user?.id;

    if (!technicianId) {
      return res.status(401).json({ success: false, message: 'Usuario no autenticado' });
    }

    const schedule = await repartidorModel.selfAssignSchedule(id, technicianId);
    res.json({
      success: true,
      data: schedule,
      message: 'Mantenimiento asignado exitosamente'
    });
  } catch (error) {
    console.error('Error en selfAssignSchedule:', error);
    res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * Historial de pedidos del repartidor (solo lectura).
 * GET /api/repartidor/delivery-history?scope=mine|all&search=&order_status=&payment_method=
 *     &origin=&product_id=&deliverer_id=&date_from=&date_to=&page=&limit=
 * "mine" = pedidos atendidos por el repartidor autenticado; "all" = de todos los repartidores.
 * Devuelve solo columnas operativas (sin deuda, crédito, montos cobrados ni comprobantes).
 */
const getDeliveryHistory = async (req, res) => {
  try {
    const result = await deliveryHistoryModel.getHistory(req.query, req.user.id);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Error en getDeliveryHistory:', error);
    res.status(500).json({ success: false, message: 'No se pudo cargar el historial de pedidos' });
  }
};

/**
 * Opciones de filtros del historial: repartidores y productos.
 * GET /api/repartidor/delivery-history/options
 */
const getDeliveryHistoryOptions = async (req, res) => {
  try {
    const options = await deliveryHistoryModel.getFilterOptions();
    res.json({ success: true, data: { ...options, me: req.user.id } });
  } catch (error) {
    console.error('Error en getDeliveryHistoryOptions:', error);
    res.status(500).json({ success: false, message: 'No se pudieron cargar los filtros' });
  }
};

/**
 * Cuadre de Inventario del repartidor (SOLO LECTURA).
 * GET /api/repartidor/inventory?warehouse_id=X  (sin warehouse_id = todos los almacenes activos)
 * Misma fuente que el módulo de Gerencia (inventoryModel.getCylinderControl) más el
 * stock en sistema por producto para comparar con el conteo físico. No hay rutas de
 * escritura para el repartidor: el cuadre editable sigue siendo exclusivo de Gerencia/Base.
 */
const getInventoryControl = async (req, res) => {
  try {
    const rawWarehouse = req.query.warehouse_id;
    let warehouseId = null;

    if (rawWarehouse !== undefined && rawWarehouse !== '') {
      warehouseId = Number(rawWarehouse);
      if (!Number.isInteger(warehouseId) || warehouseId <= 0) {
        return res.status(400).json({ success: false, message: 'El ID del almacén no es válido' });
      }
    }

    // Almacenes autorizados = almacenes activos
    const warehouses = await repartidorModel.getActiveWarehouses();
    if (warehouseId && !warehouses.some(w => Number(w.id) === warehouseId)) {
      return res.status(404).json({ success: false, message: 'El almacén no existe o no está activo' });
    }

    const [control, stock] = await Promise.all([
      inventoryModel.getCylinderControl(warehouseId),
      inventoryModel.getStockSnapshot(warehouseId)
    ]);

    res.json({
      success: true,
      data: {
        generated_at: control.generated_at,
        warehouse: control.warehouse,
        warehouses: warehouses.map(w => ({ id: w.id, name: w.name, is_main: w.is_main })),
        full: control.full,
        empty_in_warehouse: control.empty_in_warehouse,
        control: control.control,
        suppliers: control.suppliers.map(s => ({
          supplier_id: s.supplier_id,
          supplier_name: s.supplier_name,
          owes_us: s.owes_us,
          we_owe: s.we_owe,
          net: s.net
        })),
        stock
      }
    });
  } catch (error) {
    console.error('Error en getInventoryControl repartidor:', error);
    res.status(500).json({ success: false, message: 'No se pudo cargar el cuadre de inventario' });
  }
};

module.exports = {
  getSummary,
  getPendingLoans,
  searchLoans,
  registerReturn,
  getCustomerLoanHistory,
  getActiveWarehouses,
  getMySchedules,
  startService,
  completeService,
  getAvailableSchedules,
  selfAssignSchedule,
  getDeliveryHistory,
  getDeliveryHistoryOptions,
  getInventoryControl
};
