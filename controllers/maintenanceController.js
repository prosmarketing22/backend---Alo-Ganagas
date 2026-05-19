const maintenanceModel = require('../models/maintenanceModel');

/**
 * MAINTENANCE REQUESTS
 */

const getAllRequests = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      customer_id: req.query.customer_id,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
      search: req.query.search
    };

    const result = await maintenanceModel.getAllRequests(filters);
    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAllRequests:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener solicitudes de mantenimiento'
    });
  }
};

const getRequestById = async (req, res) => {
  try {
    const { id } = req.params;
    const request = await maintenanceModel.getRequestById(id);

    if (!request) {
      return res.status(404).json({
        success: false,
        error: 'Solicitud no encontrada'
      });
    }

    res.json({
      success: true,
      data: request
    });
  } catch (error) {
    console.error('Error en getRequestById:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener solicitud'
    });
  }
};


/**
 * MAINTENANCE SCHEDULES
 */

const getAllSchedules = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      technician_id: req.query.technician_id,
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const result = await maintenanceModel.getAllSchedules(filters);
    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAllSchedules:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener programaciones'
    });
  }
};

const getScheduleById = async (req, res) => {
  try {
    const { id } = req.params;
    const schedule = await maintenanceModel.getScheduleById(id);

    if (!schedule) {
      return res.status(404).json({
        success: false,
        error: 'Programación no encontrada'
      });
    }

    res.json({
      success: true,
      data: schedule
    });
  } catch (error) {
    console.error('Error en getScheduleById:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener programación'
    });
  }
};

const createSchedule = async (req, res) => {
  try {
    const { request_id, scheduled_date, technician_id } = req.body;

    if (!request_id || !scheduled_date || !technician_id) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: request_id, scheduled_date, technician_id'
      });
    }

    const userId = req.user?.id || null;
    const schedule = await maintenanceModel.createSchedule(req.body, userId);

    res.status(201).json({
      success: true,
      data: schedule,
      message: 'Programación creada exitosamente'
    });
  } catch (error) {
    console.error('Error en createSchedule:', error);
    res.status(500).json({
      success: false,
      error: 'Error al crear programación'
    });
  }
};

const updateSchedule = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await maintenanceModel.getScheduleById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Programación no encontrada'
      });
    }

    const userId = req.user?.id || null;
    const schedule = await maintenanceModel.updateSchedule(id, req.body, userId);

    res.json({
      success: true,
      data: schedule,
      message: 'Programación actualizada exitosamente'
    });
  } catch (error) {
    console.error('Error en updateSchedule:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al actualizar programación'
    });
  }
};

const deleteSchedule = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await maintenanceModel.getScheduleById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Programación no encontrada'
      });
    }

    const userId = req.user?.id || null;
    await maintenanceModel.deleteSchedule(id, userId);

    res.json({
      success: true,
      message: 'Programación cancelada exitosamente'
    });
  } catch (error) {
    console.error('Error en deleteSchedule:', error);
    res.status(500).json({
      success: false,
      error: 'Error al cancelar programación'
    });
  }
};

/**
 * MAINTENANCE SERVICES
 */

const getAllServices = async (req, res) => {
  try {
    const filters = {
      page: req.query.page,
      limit: req.query.limit,
      customer_id: req.query.customer_id,
      technician_id: req.query.technician_id,
      date_from: req.query.date_from,
      date_to: req.query.date_to
    };

    const result = await maintenanceModel.getAllServices(filters);
    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAllServices:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener servicios'
    });
  }
};

const getServiceById = async (req, res) => {
  try {
    const { id } = req.params;
    const service = await maintenanceModel.getServiceById(id);

    if (!service) {
      return res.status(404).json({
        success: false,
        error: 'Servicio no encontrado'
      });
    }

    res.json({
      success: true,
      data: service
    });
  } catch (error) {
    console.error('Error en getServiceById:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener servicio'
    });
  }
};

const createService = async (req, res) => {
  try {
    const { customer_id, service_type, description } = req.body;

    if (!customer_id || !service_type || !description) {
      return res.status(400).json({
        success: false,
        error: 'Campos requeridos: customer_id, service_type, description'
      });
    }

    const userId = req.user?.id || null;
    const service = await maintenanceModel.createService(req.body, userId);

    res.status(201).json({
      success: true,
      data: service,
      message: 'Servicio registrado exitosamente'
    });
  } catch (error) {
    console.error('Error en createService:', error);
    res.status(500).json({
      success: false,
      error: 'Error al registrar servicio'
    });
  }
};

const updateService = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await maintenanceModel.getServiceById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Servicio no encontrado'
      });
    }

    const userId = req.user?.id || null;
    const service = await maintenanceModel.updateService(id, req.body, userId);

    res.json({
      success: true,
      data: service,
      message: 'Servicio actualizado exitosamente'
    });
  } catch (error) {
    console.error('Error en updateService:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Error al actualizar servicio'
    });
  }
};

const deleteService = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await maintenanceModel.getServiceById(id);
    if (!existing) {
      return res.status(404).json({
        success: false,
        error: 'Servicio no encontrado'
      });
    }

    const userId = req.user?.id || null;
    await maintenanceModel.deleteService(id, userId);

    res.json({
      success: true,
      message: 'Servicio eliminado exitosamente'
    });
  } catch (error) {
    console.error('Error en deleteService:', error);
    res.status(500).json({
      success: false,
      error: 'Error al eliminar servicio'
    });
  }
};

/**
 * EXTRAS - Técnicos y estadísticas
 */

const getAvailableTechnicians = async (req, res) => {
  try {
    const technicians = await maintenanceModel.getAvailableTechnicians();
    res.json({
      success: true,
      data: technicians
    });
  } catch (error) {
    console.error('Error en getAvailableTechnicians:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener técnicos disponibles'
    });
  }
};

const getMaintenanceStats = async (req, res) => {
  try {
    const stats = await maintenanceModel.getMaintenanceStats();
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error en getMaintenanceStats:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener estadísticas'
    });
  }
};

module.exports = {
  getAllRequests,
  getRequestById,
  getAllSchedules,
  getScheduleById,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  getAllServices,
  getServiceById,
  createService,
  updateService,
  deleteService,
  getAvailableTechnicians,
  getMaintenanceStats
};
