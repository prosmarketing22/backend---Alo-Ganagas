const pool = require('../config/db');

/**
 * Obtener todas las asistencias con filtros
 * @param {Object} params - Filtros de búsqueda
 * @returns {Promise<Object>} Asistencias con paginación
 */
const getAll = async ({ page = 1, limit = 10, user_id, date_from, date_to, attendance_type }) => {
  const offset = (page - 1) * limit;
  let query = `
    SELECT
      a.id,
      a.user_id,
      u.full_name,
      r.name as role_name,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      a.user_id_registration,
      a.date_time_registration
    FROM attendances a
    INNER JOIN users u ON a.user_id = u.id
    INNER JOIN roles r ON u.role_id = r.id
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (user_id) {
    query += ` AND a.user_id = $${paramIndex++}`;
    params.push(user_id);
  }

  if (date_from) {
    query += ` AND a.attendance_date >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND a.attendance_date <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (attendance_type) {
    query += ` AND a.attendance_type = $${paramIndex++}`;
    params.push(attendance_type);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY a.attendance_date DESC, a.check_in_time DESC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return {
    data: result.rows,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
};

/**
 * Obtener asistencias de hoy
 * @returns {Promise<Array>} Asistencias del día actual
 */
const getToday = async () => {
  const query = `
    SELECT
      a.id,
      a.user_id,
      u.full_name,
      r.name as role_name,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      CASE
        WHEN a.check_out_time IS NULL THEN 'active'
        ELSE 'completed'
      END as status
    FROM attendances a
    INNER JOIN users u ON a.user_id = u.id
    INNER JOIN roles r ON u.role_id = r.id
    WHERE a.attendance_date = CURRENT_DATE
    ORDER BY a.check_in_time DESC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Marcar entrada (check-in) o salida (check-out)
 * Si ya existe registro del día, marca salida; si no, crea entrada
 * @param {Object} data - Datos de asistencia
 * @param {number} userId - ID del usuario que registra
 * @returns {Promise<Object>} Registro de asistencia
 */
const checkIn = async (data, userId) => {
  const checkQuery = `
    SELECT id, check_in_time, check_out_time
    FROM attendances
    WHERE user_id = $1 AND attendance_date = CURRENT_DATE
  `;
  const checkResult = await pool.query(checkQuery, [data.user_id]);

  if (checkResult.rows.length > 0) {
    const existing = checkResult.rows[0];

    if (existing.check_out_time) {
      throw new Error('Ya existe un registro completo de asistencia para hoy');
    }

    const updateQuery = `
      UPDATE attendances
      SET check_out_time = CURRENT_TIME,
          notes = COALESCE(notes || ' | ', '') || COALESCE($2, '')
      WHERE id = $1
      RETURNING id, user_id, attendance_date, check_in_time, check_out_time, attendance_type, notes
    `;
    const result = await pool.query(updateQuery, [existing.id, data.notes || null]);
    return { ...result.rows[0], action: 'check_out' };
  }

  const insertQuery = `
    INSERT INTO attendances (
      user_id,
      attendance_date,
      check_in_time,
      attendance_type,
      notes,
      user_id_registration
    ) VALUES ($1, CURRENT_DATE, CURRENT_TIME, $2, $3, $4)
    RETURNING id, user_id, attendance_date, check_in_time, check_out_time, attendance_type, notes
  `;
  const values = [
    data.user_id,
    data.attendance_type || 'NORMAL',
    data.notes || null,
    userId
  ];
  const result = await pool.query(insertQuery, values);
  return { ...result.rows[0], action: 'check_in' };
};

/**
 * Obtener historial de asistencias de un usuario
 * @param {number} userId - ID del usuario
 * @param {number} month - Mes (1-12)
 * @param {number} year - Año
 * @returns {Promise<Array>} Historial de asistencias
 */
const getByUser = async (userId, month, year) => {
  const query = `
    SELECT
      a.id,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      CASE
        WHEN a.check_out_time IS NULL THEN 'incomplete'
        ELSE 'complete'
      END as status,
      CASE
        WHEN a.check_out_time IS NOT NULL THEN
          EXTRACT(EPOCH FROM (a.check_out_time - a.check_in_time)) / 3600
        ELSE NULL
      END as worked_hours
    FROM attendances a
    WHERE a.user_id = $1
      AND EXTRACT(MONTH FROM a.attendance_date) = $2
      AND EXTRACT(YEAR FROM a.attendance_date) = $3
    ORDER BY a.attendance_date DESC
  `;
  const result = await pool.query(query, [userId, month, year]);
  return result.rows;
};

/**
 * Obtener resumen mensual de asistencias por usuario
 * @param {number} month - Mes (1-12)
 * @param {number} year - Año
 * @returns {Promise<Array>} Resumen de asistencias
 */
const getSummary = async (month, year) => {
  const query = `
    SELECT
      u.id as user_id,
      u.full_name,
      r.name as role_name,
      COUNT(a.id) as total_days,
      COUNT(CASE WHEN a.check_out_time IS NOT NULL THEN 1 END) as complete_days,
      COUNT(CASE WHEN a.check_out_time IS NULL THEN 1 END) as incomplete_days,
      COUNT(CASE WHEN a.attendance_type = 'TARDANZA' THEN 1 END) as late_days,
      COUNT(CASE WHEN a.attendance_type = 'FALTA' THEN 1 END) as absence_days,
      ROUND(
        COALESCE(
          SUM(
            CASE WHEN a.check_out_time IS NOT NULL THEN
              EXTRACT(EPOCH FROM (a.check_out_time - a.check_in_time)) / 3600
            ELSE 0
            END
          ), 0
        )::numeric, 2
      ) as total_hours
    FROM users u
    INNER JOIN roles r ON u.role_id = r.id
    LEFT JOIN attendances a ON u.id = a.user_id
      AND EXTRACT(MONTH FROM a.attendance_date) = $1
      AND EXTRACT(YEAR FROM a.attendance_date) = $2
    WHERE u.role_id IN (1, 2, 3) AND u.status = 'active'
    GROUP BY u.id, u.full_name, r.name
    ORDER BY u.full_name ASC
  `;
  const result = await pool.query(query, [month, year]);
  return result.rows;
};

/**
 * Obtener todos los colaboradores con su estado de asistencia del día
 * @returns {Promise<Array>} Colaboradores con estado de asistencia
 */
const getCollaboratorsToday = async () => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      r.name as role_name,
      SUBSTRING(u.full_name, 1, 1) as initial,
      a.id as attendance_id,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      CASE
        WHEN a.id IS NULL THEN NULL
        WHEN a.check_out_time IS NULL THEN 'active'
        ELSE 'completed'
      END as attendance_status
    FROM users u
    INNER JOIN roles r ON u.role_id = r.id
    LEFT JOIN attendances a ON u.id = a.user_id AND a.attendance_date = CURRENT_DATE
    WHERE u.role_id IN (1, 2, 3) AND u.status = 'active'
    ORDER BY u.full_name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Marcar asistencia de un colaborador
 * @param {Object} data - Datos de asistencia
 * @param {number} userId - ID del usuario que registra
 * @returns {Promise<Object>} Registro de asistencia
 */
const markAttendance = async (data, userId) => {
  const checkQuery = `
    SELECT id, attendance_type
    FROM attendances
    WHERE user_id = $1 AND attendance_date = CURRENT_DATE
  `;
  const checkResult = await pool.query(checkQuery, [data.user_id]);

  if (checkResult.rows.length > 0) {
    const existing = checkResult.rows[0];
    const updateQuery = `
      UPDATE attendances
      SET attendance_type = $2
      WHERE id = $1
      RETURNING id, user_id, attendance_date, check_in_time, check_out_time, attendance_type, notes
    `;
    const result = await pool.query(updateQuery, [existing.id, data.attendance_type]);
    return result.rows[0];
  }

  const insertQuery = `
    INSERT INTO attendances (
      user_id,
      attendance_date,
      check_in_time,
      attendance_type,
      notes,
      user_id_registration
    ) VALUES ($1, CURRENT_DATE, CURRENT_TIME, $2, $3, $4)
    RETURNING id, user_id, attendance_date, check_in_time, check_out_time, attendance_type, notes
  `;
  const values = [
    data.user_id,
    data.attendance_type,
    data.notes || null,
    userId
  ];
  const result = await pool.query(insertQuery, values);
  return result.rows[0];
};

/**
 * Marcar a todos los colaboradores sin registro como presentes
 * @param {number} userId - ID del usuario que registra
 * @returns {Promise<number>} Cantidad de registros creados
 */
const markAllPresent = async (userId) => {
  const query = `
    INSERT INTO attendances (
      user_id,
      attendance_date,
      check_in_time,
      attendance_type,
      notes,
      user_id_registration
    )
    SELECT
      u.id,
      CURRENT_DATE,
      CURRENT_TIME,
      'NORMAL',
      'Marcado automáticamente',
      $1
    FROM users u
    WHERE u.role_id IN (1, 2, 3)
      AND u.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM attendances a
        WHERE a.user_id = u.id AND a.attendance_date = CURRENT_DATE
      )
  `;
  const result = await pool.query(query, [userId]);
  return result.rowCount;
};

/**
 * Obtener métricas globales de asistencias cerradas con filtros
 * @param {Object} filters - Filtros opcionales
 * @returns {Promise<Object>} Métricas de asistencias
 */
const getHistorySummary = async (filters = {}) => {
  let query = `
    SELECT
      COUNT(*) as total_registros,
      COUNT(CASE WHEN attendance_type = 'NORMAL' THEN 1 END) as presentes,
      COUNT(CASE WHEN attendance_type = 'FALTA' THEN 1 END) as ausentes,
      COUNT(CASE WHEN attendance_type = 'TARDANZA' THEN 1 END) as tardanzas,
      COUNT(CASE WHEN check_out_time IS NOT NULL AND check_out_time < '17:00:00' THEN 1 END) as salidas_tempranas,
      COUNT(DISTINCT attendance_date) as dias_cerrados
    FROM attendances a
    WHERE a.is_closed = true
  `;
  const params = [];
  let paramIndex = 1;

  if (filters.collaborator_id) {
    query += ` AND a.user_id = $${paramIndex++}`;
    params.push(filters.collaborator_id);
  }

  if (filters.status) {
    query += ` AND a.attendance_type = $${paramIndex++}`;
    params.push(filters.status);
  }

  if (filters.date_from) {
    query += ` AND a.attendance_date >= $${paramIndex++}`;
    params.push(filters.date_from);
  }

  if (filters.date_to) {
    query += ` AND a.attendance_date <= $${paramIndex++}`;
    params.push(filters.date_to);
  }

  const result = await pool.query(query, params);
  return result.rows[0];
};

/**
 * Obtener estructura de años disponibles con cantidad de meses (solo asistencias cerradas)
 * @param {Object} filters - Filtros opcionales (collaborator_id, status)
 * @returns {Promise<Array>} Años con cantidad de meses y días cerrados
 */
const getYearsTree = async (filters = {}) => {
  let query = `
    SELECT
      EXTRACT(YEAR FROM attendance_date) as year,
      COUNT(DISTINCT EXTRACT(MONTH FROM attendance_date)) as months_count,
      COUNT(DISTINCT attendance_date) as days_count
    FROM attendances
    WHERE is_closed = true
  `;
  const params = [];
  let paramIndex = 1;

  if (filters.collaborator_id) {
    query += ` AND user_id = $${paramIndex++}`;
    params.push(filters.collaborator_id);
  }

  if (filters.status) {
    query += ` AND attendance_type = $${paramIndex++}`;
    params.push(filters.status);
  }

  query += `
    GROUP BY EXTRACT(YEAR FROM attendance_date)
    ORDER BY year DESC
  `;

  const result = await pool.query(query, params);
  return result.rows.map(row => ({
    year: parseInt(row.year),
    months_count: parseInt(row.months_count),
    days_count: parseInt(row.days_count)
  }));
};

/**
 * Obtener meses con días cerrados de un año específico
 * @param {number} year - Año
 * @param {Object} filters - Filtros opcionales (collaborator_id, status)
 * @returns {Promise<Array>} Meses con días cerrados
 */
const getMonthsByYear = async (year, filters = {}) => {
  let query = `
    SELECT
      EXTRACT(MONTH FROM attendance_date) as month,
      COUNT(DISTINCT attendance_date) as days_count
    FROM attendances
    WHERE is_closed = true
      AND EXTRACT(YEAR FROM attendance_date) = $1
  `;
  const params = [year];
  let paramIndex = 2;

  if (filters.collaborator_id) {
    query += ` AND user_id = $${paramIndex++}`;
    params.push(filters.collaborator_id);
  }

  if (filters.status) {
    query += ` AND attendance_type = $${paramIndex++}`;
    params.push(filters.status);
  }

  query += `
    GROUP BY EXTRACT(MONTH FROM attendance_date)
    ORDER BY month DESC
  `;

  const result = await pool.query(query, params);
  return result.rows.map(row => ({
    month: parseInt(row.month),
    days_count: parseInt(row.days_count)
  }));
};

/**
 * Obtener días cerrados de un mes específico
 * @param {number} year - Año
 * @param {number} month - Mes (1-12)
 * @param {Object} filters - Filtros opcionales (collaborator_id, status)
 * @returns {Promise<Array>} Días cerrados con resumen
 */
const getDaysByYearMonth = async (year, month, filters = {}) => {
  let query = `
    SELECT
      attendance_date,
      COUNT(*) as total_colaboradores,
      COUNT(CASE WHEN attendance_type = 'NORMAL' THEN 1 END) as presentes,
      COUNT(CASE WHEN attendance_type = 'FALTA' THEN 1 END) as ausentes,
      COUNT(CASE WHEN attendance_type = 'TARDANZA' THEN 1 END) as tardanzas,
      MIN(closed_at) as closed_at
    FROM attendances
    WHERE is_closed = true
      AND EXTRACT(YEAR FROM attendance_date) = $1
      AND EXTRACT(MONTH FROM attendance_date) = $2
  `;
  const params = [year, month];
  let paramIndex = 3;

  if (filters.collaborator_id) {
    query += ` AND user_id = $${paramIndex++}`;
    params.push(filters.collaborator_id);
  }

  if (filters.status) {
    query += ` AND attendance_type = $${paramIndex++}`;
    params.push(filters.status);
  }

  query += `
    GROUP BY attendance_date
    ORDER BY attendance_date DESC
  `;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener asistencias de un día específico
 * @param {string} date - Fecha en formato YYYY-MM-DD
 * @param {Object} filters - Filtros opcionales (collaborator_id, status)
 * @returns {Promise<Array>} Asistencias del día
 */
const getByDate = async (date, filters = {}) => {
  let query = `
    SELECT
      a.id,
      a.user_id,
      u.full_name,
      r.name as role_name,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      a.is_closed,
      a.closed_at,
      cb.full_name as closed_by_name
    FROM attendances a
    INNER JOIN users u ON a.user_id = u.id
    INNER JOIN roles r ON u.role_id = r.id
    LEFT JOIN users cb ON a.closed_by = cb.id
    WHERE a.attendance_date = $1
      AND a.is_closed = true
  `;
  const params = [date];
  let paramIndex = 2;

  if (filters.collaborator_id) {
    query += ` AND a.user_id = $${paramIndex++}`;
    params.push(filters.collaborator_id);
  }

  if (filters.status) {
    query += ` AND a.attendance_type = $${paramIndex++}`;
    params.push(filters.status);
  }

  query += ` ORDER BY u.full_name ASC`;

  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Obtener asistencias cerradas de un mes específico agrupadas por día
 * @param {number} year - Año
 * @param {number} month - Mes (1-12)
 * @returns {Promise<Array>} Asistencias cerradas del mes
 */
const getByYearMonth = async (year, month) => {
  const query = `
    SELECT
      a.id,
      a.user_id,
      u.full_name,
      r.name as role_name,
      a.attendance_date,
      a.check_in_time,
      a.check_out_time,
      a.attendance_type,
      a.notes,
      a.is_closed,
      CASE
        WHEN a.check_out_time IS NULL THEN 'incomplete'
        ELSE 'complete'
      END as status
    FROM attendances a
    INNER JOIN users u ON a.user_id = u.id
    INNER JOIN roles r ON u.role_id = r.id
    WHERE EXTRACT(YEAR FROM a.attendance_date) = $1
      AND EXTRACT(MONTH FROM a.attendance_date) = $2
      AND a.is_closed = true
    ORDER BY a.attendance_date DESC, u.full_name ASC
  `;
  const result = await pool.query(query, [year, month]);
  return result.rows;
};

/**
 * Obtener estado del día (si está cerrado o no)
 * @param {string} date - Fecha en formato YYYY-MM-DD
 * @returns {Promise<Object>} Estado del día
 */
const getDayStatus = async (date) => {
  const query = `
    SELECT
      COUNT(*) as total_attendances,
      COUNT(CASE WHEN is_closed = true THEN 1 END) as closed_count,
      BOOL_OR(is_closed) as is_closed
    FROM attendances
    WHERE attendance_date = $1
  `;
  const result = await pool.query(query, [date]);
  const row = result.rows[0];

  return {
    date,
    total_attendances: parseInt(row.total_attendances) || 0,
    is_closed: row.is_closed || false
  };
};

/**
 * Cerrar asistencias del día
 * @param {string} date - Fecha en formato YYYY-MM-DD
 * @param {number} userId - ID del usuario que cierra
 * @returns {Promise<Object>} Resultado del cierre
 */
const closeDayAttendances = async (date, userId) => {
  const query = `
    UPDATE attendances
    SET
      is_closed = true,
      closed_at = NOW(),
      closed_by = $2,
      user_id_modification = $2,
      date_time_modification = NOW()
    WHERE attendance_date = $1
      AND is_closed = false
    RETURNING id
  `;
  const result = await pool.query(query, [date, userId]);
  return {
    count: result.rowCount,
    closed_date: date
  };
};

/**
 * Reabrir asistencias del día
 * @param {string} date - Fecha en formato YYYY-MM-DD
 * @param {number} userId - ID del usuario que reabre
 * @returns {Promise<Object>} Resultado de la reapertura
 */
const reopenDayAttendances = async (date, userId) => {
  const query = `
    UPDATE attendances
    SET
      is_closed = false,
      closed_at = NULL,
      closed_by = NULL,
      user_id_modification = $2,
      date_time_modification = NOW()
    WHERE attendance_date = $1
      AND is_closed = true
    RETURNING id
  `;
  const result = await pool.query(query, [date, userId]);
  return {
    count: result.rowCount,
    reopened_date: date
  };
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
  closeDayAttendances,
  reopenDayAttendances
};
