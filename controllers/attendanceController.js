const attendanceModel = require('../models/attendanceModel');
const collaboratorModel = require('../models/collaboratorModel');

/**
 * Listar asistencias con filtros y paginación
 */
const getAll = async (req, res) => {
  try {
    const { page, limit, user_id, date_from, date_to, attendance_type } = req.query;
    const result = await attendanceModel.getAll({
      page,
      limit,
      user_id,
      date_from,
      date_to,
      attendance_type
    });

    res.json({
      success: true,
      data: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error en getAll attendances:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las asistencias'
    });
  }
};

/**
 * Obtener asistencias de hoy
 */
const getToday = async (req, res) => {
  try {
    const attendances = await attendanceModel.getToday();

    res.json({
      success: true,
      data: attendances
    });
  } catch (error) {
    console.error('Error en getToday attendances:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las asistencias de hoy'
    });
  }
};

/**
 * Marcar entrada o salida (check-in/check-out)
 */
const checkIn = async (req, res) => {
  try {
    const { user_id, attendance_type, notes } = req.body;

    if (!user_id) {
      return res.status(400).json({
        success: false,
        error: 'El ID del usuario es requerido'
      });
    }

    const collaborator = await collaboratorModel.getById(user_id);
    if (!collaborator) {
      return res.status(400).json({
        success: false,
        error: 'El usuario especificado no es un colaborador válido'
      });
    }

    if (collaborator.status !== 'active') {
      return res.status(400).json({
        success: false,
        error: 'El colaborador no está activo'
      });
    }

    const validTypes = ['NORMAL', 'TARDANZA', 'FALTA', 'PERMISO', 'VACACIONES'];
    if (attendance_type && !validTypes.includes(attendance_type)) {
      return res.status(400).json({
        success: false,
        error: `Tipo de asistencia inválido. Valores permitidos: ${validTypes.join(', ')}`
      });
    }

    const userId = req.user?.id || null;
    const attendance = await attendanceModel.checkIn({
      user_id,
      attendance_type,
      notes
    }, userId);

    const message = attendance.action === 'check_in'
      ? 'Entrada registrada exitosamente'
      : 'Salida registrada exitosamente';

    res.status(201).json({
      success: true,
      data: attendance,
      message
    });
  } catch (error) {
    if (error.message === 'Ya existe un registro completo de asistencia para hoy') {
      return res.status(400).json({
        success: false,
        error: error.message
      });
    }

    console.error('Error en checkIn attendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al registrar la asistencia'
    });
  }
};

/**
 * Obtener historial de asistencias de un usuario
 */
const getByUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const { month, year } = req.query;

    const currentDate = new Date();
    const currentMonth = month ? parseInt(month) : currentDate.getMonth() + 1;
    const currentYear = year ? parseInt(year) : currentDate.getFullYear();

    if (currentMonth < 1 || currentMonth > 12) {
      return res.status(400).json({
        success: false,
        error: 'Mes inválido. Debe estar entre 1 y 12'
      });
    }

    const collaborator = await collaboratorModel.getById(userId);
    if (!collaborator) {
      return res.status(404).json({
        success: false,
        error: 'Colaborador no encontrado'
      });
    }

    const attendances = await attendanceModel.getByUser(userId, currentMonth, currentYear);

    res.json({
      success: true,
      data: {
        user: {
          id: collaborator.id,
          full_name: collaborator.full_name,
          role_name: collaborator.role_name
        },
        month: currentMonth,
        year: currentYear,
        attendances
      }
    });
  } catch (error) {
    console.error('Error en getByUser attendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el historial de asistencias'
    });
  }
};

/**
 * Obtener resumen mensual de asistencias
 */
const getSummary = async (req, res) => {
  try {
    const { month, year } = req.query;

    const currentDate = new Date();
    const currentMonth = month ? parseInt(month) : currentDate.getMonth() + 1;
    const currentYear = year ? parseInt(year) : currentDate.getFullYear();

    if (currentMonth < 1 || currentMonth > 12) {
      return res.status(400).json({
        success: false,
        error: 'Mes inválido. Debe estar entre 1 y 12'
      });
    }

    const summary = await attendanceModel.getSummary(currentMonth, currentYear);

    res.json({
      success: true,
      data: {
        month: currentMonth,
        year: currentYear,
        summary
      }
    });
  } catch (error) {
    console.error('Error en getSummary attendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el resumen de asistencias'
    });
  }
};

/**
 * Obtener todos los colaboradores con su estado de asistencia del día
 */
const getCollaboratorsToday = async (req, res) => {
  try {
    const collaborators = await attendanceModel.getCollaboratorsToday();

    res.json({
      success: true,
      data: collaborators
    });
  } catch (error) {
    console.error('Error en getCollaboratorsToday:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los colaboradores del día'
    });
  }
};

/**
 * Marcar asistencia de un colaborador
 */
const markAttendance = async (req, res) => {
  try {
    const { user_id, attendance_type } = req.body;

    if (!user_id) {
      return res.status(400).json({
        success: false,
        error: 'El ID del usuario es requerido'
      });
    }

    if (!attendance_type) {
      return res.status(400).json({
        success: false,
        error: 'El tipo de asistencia es requerido'
      });
    }

    const validTypes = ['NORMAL', 'TARDANZA', 'FALTA'];
    if (!validTypes.includes(attendance_type)) {
      return res.status(400).json({
        success: false,
        error: `Tipo de asistencia inválido. Valores permitidos: ${validTypes.join(', ')}`
      });
    }

    const collaborator = await collaboratorModel.getById(user_id);
    if (!collaborator) {
      return res.status(400).json({
        success: false,
        error: 'El usuario especificado no es un colaborador válido'
      });
    }

    if (collaborator.status !== 'active') {
      return res.status(400).json({
        success: false,
        error: 'El colaborador no está activo'
      });
    }

    const userId = req.user?.id || null;
    const attendance = await attendanceModel.markAttendance({
      user_id,
      attendance_type
    }, userId);

    res.status(201).json({
      success: true,
      data: attendance,
      message: 'Asistencia registrada exitosamente'
    });
  } catch (error) {
    console.error('Error en markAttendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al marcar la asistencia'
    });
  }
};

/**
 * Marcar a todos los colaboradores sin registro como presentes
 */
const markAllPresent = async (req, res) => {
  try {
    const userId = req.user?.id || null;
    const count = await attendanceModel.markAllPresent(userId);

    res.json({
      success: true,
      data: {
        count,
        message: `${count} colaboradores marcados como presentes`
      }
    });
  } catch (error) {
    console.error('Error en markAllPresent:', error);
    res.status(500).json({
      success: false,
      error: 'Error al marcar todos como presentes'
    });
  }
};

/**
 * Obtener métricas globales de asistencias con filtros
 */
const getHistorySummary = async (req, res) => {
  try {
    const { collaborator_id, status, date_from, date_to } = req.query;

    const metrics = await attendanceModel.getHistorySummary({
      collaborator_id,
      status,
      date_from,
      date_to
    });

    res.json({
      success: true,
      data: metrics
    });
  } catch (error) {
    console.error('Error en getHistorySummary:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las métricas de asistencias'
    });
  }
};

/**
 * Obtener estructura de años disponibles con cantidad de meses
 */
const getYearsTree = async (req, res) => {
  try {
    const { collaborator_id, status } = req.query;
    const filters = {};
    if (collaborator_id) filters.collaborator_id = collaborator_id;
    if (status) filters.status = status;

    const years = await attendanceModel.getYearsTree(filters);

    res.json({
      success: true,
      data: years
    });
  } catch (error) {
    console.error('Error en getYearsTree:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener la estructura de años'
    });
  }
};

/**
 * Obtener meses con días cerrados de un año
 */
const getMonthsByYear = async (req, res) => {
  try {
    const { year } = req.params;
    const { collaborator_id, status } = req.query;
    const yearNum = parseInt(year);

    if (!year || yearNum < 2000 || yearNum > 2100) {
      return res.status(400).json({
        success: false,
        error: 'Año inválido'
      });
    }

    const filters = {};
    if (collaborator_id) filters.collaborator_id = collaborator_id;
    if (status) filters.status = status;

    const months = await attendanceModel.getMonthsByYear(yearNum, filters);

    res.json({
      success: true,
      data: {
        year: yearNum,
        months
      }
    });
  } catch (error) {
    console.error('Error en getMonthsByYear:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los meses del año'
    });
  }
};

/**
 * Obtener días cerrados de un mes específico
 */
const getDaysByYearMonth = async (req, res) => {
  try {
    const { year, month } = req.params;
    const { collaborator_id, status } = req.query;
    const yearNum = parseInt(year);
    const monthNum = parseInt(month);

    if (monthNum < 1 || monthNum > 12) {
      return res.status(400).json({
        success: false,
        error: 'Mes inválido. Debe estar entre 1 y 12'
      });
    }

    if (yearNum < 2000 || yearNum > 2100) {
      return res.status(400).json({
        success: false,
        error: 'Año inválido'
      });
    }

    const filters = {};
    if (collaborator_id) filters.collaborator_id = collaborator_id;
    if (status) filters.status = status;

    const days = await attendanceModel.getDaysByYearMonth(yearNum, monthNum, filters);

    res.json({
      success: true,
      data: {
        year: yearNum,
        month: monthNum,
        days
      }
    });
  } catch (error) {
    console.error('Error en getDaysByYearMonth:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener los días del mes'
    });
  }
};

/**
 * Obtener asistencias de un día específico
 */
const getByDate = async (req, res) => {
  try {
    const { date } = req.params;
    const { collaborator_id, status } = req.query;

    if (!date) {
      return res.status(400).json({
        success: false,
        error: 'La fecha es requerida'
      });
    }

    const filters = {};
    if (collaborator_id) filters.collaborator_id = collaborator_id;
    if (status) filters.status = status;

    const attendances = await attendanceModel.getByDate(date, filters);

    res.json({
      success: true,
      data: {
        date,
        attendances
      }
    });
  } catch (error) {
    console.error('Error en getByDate:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las asistencias del día'
    });
  }
};

/**
 * Obtener asistencias de un mes específico
 */
const getByYearMonth = async (req, res) => {
  try {
    const { year, month } = req.query;

    if (!year || !month) {
      return res.status(400).json({
        success: false,
        error: 'El año y el mes son requeridos'
      });
    }

    const yearNum = parseInt(year);
    const monthNum = parseInt(month);

    if (monthNum < 1 || monthNum > 12) {
      return res.status(400).json({
        success: false,
        error: 'Mes inválido. Debe estar entre 1 y 12'
      });
    }

    if (yearNum < 2000 || yearNum > 2100) {
      return res.status(400).json({
        success: false,
        error: 'Año inválido'
      });
    }

    const attendances = await attendanceModel.getByYearMonth(yearNum, monthNum);

    res.json({
      success: true,
      data: {
        year: yearNum,
        month: monthNum,
        attendances
      }
    });
  } catch (error) {
    console.error('Error en getByYearMonth:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener las asistencias del mes'
    });
  }
};

/**
 * Obtener estado del día (cerrado/abierto)
 */
const getDayStatus = async (req, res) => {
  try {
    const { date } = req.query;
    const targetDate = date || new Date().toISOString().split('T')[0];

    const status = await attendanceModel.getDayStatus(targetDate);

    res.json({
      success: true,
      data: status
    });
  } catch (error) {
    console.error('Error en getDayStatus:', error);
    res.status(500).json({
      success: false,
      error: 'Error al obtener el estado del día'
    });
  }
};

/**
 * Cerrar asistencias del día
 */
const closeDayAttendance = async (req, res) => {
  try {
    const { date } = req.body;
    const targetDate = date || new Date().toISOString().split('T')[0];
    const userId = req.user?.id || null;

    const result = await attendanceModel.closeDayAttendances(targetDate, userId);

    res.json({
      success: true,
      data: result,
      message: `${result.count} asistencias cerradas correctamente`
    });
  } catch (error) {
    console.error('Error en closeDayAttendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al cerrar las asistencias del día'
    });
  }
};

/**
 * Reabrir asistencias del día
 */
const reopenDayAttendance = async (req, res) => {
  try {
    const { date } = req.body;
    const targetDate = date || new Date().toISOString().split('T')[0];
    const userId = req.user?.id || null;

    const result = await attendanceModel.reopenDayAttendances(targetDate, userId);

    res.json({
      success: true,
      data: result,
      message: `${result.count} asistencias reabiertas correctamente`
    });
  } catch (error) {
    console.error('Error en reopenDayAttendance:', error);
    res.status(500).json({
      success: false,
      error: 'Error al reabrir las asistencias del día'
    });
  }
};

module.exports = {
  getAll,
  getToday,
  checkIn,
  getByUser,
  getSummary,
  getCollaboratorsToday,
  markAttendance,
  markAllPresent,
  getHistorySummary,
  getYearsTree,
  getMonthsByYear,
  getDaysByYearMonth,
  getByYearMonth,
  getByDate,
  getDayStatus,
  closeDayAttendance,
  reopenDayAttendance
};
