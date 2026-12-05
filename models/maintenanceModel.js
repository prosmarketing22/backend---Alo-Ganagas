const pool = require('../config/db');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

/**
 * MAINTENANCE REQUESTS (Solicitudes de mantenimiento)
 * Campos correctos según schema: request_datetime, scheduled_datetime, notes
 */

const getAllRequests = async (filters = {}) => {
  const { page = 1, limit = 20, status, customer_id, date_from, date_to, search } = filters;
  const offset = (page - 1) * limit;

  const baseFrom = `
    FROM maintenance_requests mr
    JOIN customers cust ON mr.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    WHERE 1=1
  `;

  let whereClause = '';
  const params = [];
  let paramIndex = 1;

  if (status) {
    whereClause += ` AND mr.status = $${paramIndex++}`;
    params.push(status);
  }

  if (customer_id) {
    whereClause += ` AND mr.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (date_from) {
    whereClause += ` AND DATE(mr.request_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    whereClause += ` AND DATE(mr.request_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  // Búsqueda universal (sin tildes ni mayúsculas, palabras en cualquier orden), igual que Clientes
  if (search) {
    const addParam = (value) => {
      params.push(value);
      return `$${paramIndex++}`;
    };
    const haystack = searchHaystackSql(customerSearchColumns('u', 'cust'), 'mr.description', 'mr.request_number');
    searchConditions(search, addParam, haystack).forEach((condition) => {
      whereClause += ` AND ${condition}`;
    });
  }

  const countQuery = `SELECT COUNT(*) ${baseFrom} ${whereClause}`;
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  const dataQuery = `
    SELECT
      mr.id,
      mr.customer_id,
      mr.request_number,
      u.full_name as customer_name,
      u.phone as customer_phone,
      u.email as customer_email,
      cust.address,
      cust.district,
      mr.request_datetime,
      mr.scheduled_datetime,
      mr.request_type,
      mr.description,
      mr.status,
      mr.priority,
      mr.notes,
      mr.date_time_registration,
      mr.date_time_modification,
      (
        SELECT COUNT(*) FROM maintenance_schedules ms
        WHERE ms.request_id = mr.id AND ms.status != 'CANCELADO'
      ) as schedules_count
    ${baseFrom} ${whereClause}
    ORDER BY mr.request_datetime DESC, mr.priority DESC
    LIMIT $${paramIndex++} OFFSET $${paramIndex}
  `;
  params.push(limit, offset);

  const result = await pool.query(dataQuery, params);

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

const getRequestById = async (id) => {
  const query = `
    SELECT
      mr.*,
      u.full_name as customer_name,
      u.phone as customer_phone,
      u.email as customer_email,
      cust.address,
      cust.district,
      cust.reference,
      cust.latitude,
      cust.longitude
    FROM maintenance_requests mr
    JOIN customers cust ON mr.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    WHERE mr.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};


/**
 * MAINTENANCE SCHEDULES (Programación de mantenimientos)
 * Campos correctos: scheduled_date, scheduled_time_from, scheduled_time_to, visit_address, etc.
 */

/**
 * Generar número de programación único
 */
const generateScheduleNumber = async () => {
  const year = new Date().getFullYear();
  const prefix = `MS${year}`;

  const query = `
    SELECT schedule_number FROM maintenance_schedules
    WHERE schedule_number LIKE $1
    ORDER BY schedule_number DESC
    LIMIT 1
  `;
  const result = await pool.query(query, [`${prefix}%`]);

  let nextNumber = 1;
  if (result.rows.length > 0) {
    const lastNumber = parseInt(result.rows[0].schedule_number.replace(prefix, ''));
    nextNumber = lastNumber + 1;
  }

  return `${prefix}${nextNumber.toString().padStart(5, '0')}`;
};

const getAllSchedules = async (filters = {}) => {
  const { page = 1, limit = 20, status, technician_id, date_from, date_to } = filters;
  const offset = (page - 1) * limit;

  let query = `
    SELECT
      ms.id,
      ms.request_id,
      ms.customer_id,
      ms.schedule_number,
      u.full_name as customer_name,
      u.phone as customer_phone,
      ms.visit_address as address,
      ms.visit_reference as reference,
      ms.district,
      ms.scheduled_date,
      ms.scheduled_time_from,
      ms.scheduled_time_to,
      ms.technician_id,
      tech.full_name as technician_name,
      ms.status,
      ms.notes,
      ms.customer_confirmed,
      ms.confirmation_datetime,
      ms.date_time_registration,
      mr.request_type,
      mr.description as request_description,
      mr.priority
    FROM maintenance_schedules ms
    JOIN customers cust ON ms.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN maintenance_requests mr ON ms.request_id = mr.id
    LEFT JOIN users tech ON ms.technician_id = tech.id
    WHERE 1=1
  `;
  const params = [];
  let paramIndex = 1;

  if (status) {
    query += ` AND ms.status = $${paramIndex++}`;
    params.push(status);
  }

  if (technician_id) {
    query += ` AND ms.technician_id = $${paramIndex++}`;
    params.push(technician_id);
  }

  if (date_from) {
    query += ` AND ms.scheduled_date >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND ms.scheduled_date <= $${paramIndex++}`;
    params.push(date_to);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY ms.scheduled_date ASC, ms.scheduled_time_from ASC LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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

const getScheduleById = async (id) => {
  const query = `
    SELECT
      ms.*,
      u.full_name as customer_name,
      u.phone as customer_phone,
      u.email as customer_email,
      tech.full_name as technician_name,
      mr.request_type,
      mr.description as request_description,
      mr.priority,
      mr.request_number
    FROM maintenance_schedules ms
    JOIN customers cust ON ms.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN maintenance_requests mr ON ms.request_id = mr.id
    LEFT JOIN users tech ON ms.technician_id = tech.id
    WHERE ms.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

const createSchedule = async (data, userId) => {
  const {
    request_id,
    customer_id,
    scheduled_date,
    scheduled_time_from,
    scheduled_time_to,
    technician_id,
    visit_address,
    visit_reference,
    district,
    latitude,
    longitude,
    notes
  } = data;

  const scheduleNumber = await generateScheduleNumber();

  // Si viene de una request, obtener customer_id de ahí
  let finalCustomerId = customer_id;
  if (request_id && !customer_id) {
    const requestQuery = `SELECT customer_id FROM maintenance_requests WHERE id = $1`;
    const requestResult = await pool.query(requestQuery, [request_id]);
    if (requestResult.rows.length > 0) {
      finalCustomerId = requestResult.rows[0].customer_id;
    }
  }

  // Obtener dirección del cliente si no se proporciona
  let finalAddress = visit_address;
  let finalReference = visit_reference;
  let finalDistrict = district;
  let finalLat = latitude;
  let finalLng = longitude;

  if (!visit_address && finalCustomerId) {
    const customerQuery = `SELECT address, reference, district, latitude, longitude FROM customers WHERE id = $1`;
    const customerResult = await pool.query(customerQuery, [finalCustomerId]);
    if (customerResult.rows.length > 0) {
      finalAddress = customerResult.rows[0].address;
      finalReference = visit_reference || customerResult.rows[0].reference;
      finalDistrict = district || customerResult.rows[0].district;
      finalLat = latitude || customerResult.rows[0].latitude;
      finalLng = longitude || customerResult.rows[0].longitude;
    }
  }

  const query = `
    INSERT INTO maintenance_schedules (
      request_id, customer_id, schedule_number, scheduled_date,
      scheduled_time_from, scheduled_time_to, technician_id,
      visit_address, visit_reference, district, latitude, longitude,
      notes, status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'PROGRAMADA', $14)
    RETURNING *
  `;
  const result = await pool.query(query, [
    request_id || null,
    finalCustomerId,
    scheduleNumber,
    scheduled_date,
    scheduled_time_from || null,
    scheduled_time_to || null,
    technician_id,
    finalAddress,
    finalReference || null,
    finalDistrict || null,
    finalLat || null,
    finalLng || null,
    notes || null,
    userId
  ]);

  // Actualizar estado de la request si existe
  if (request_id) {
    await pool.query(`
      UPDATE maintenance_requests
      SET status = 'ASIGNADO',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1 AND status = 'PENDIENTE'
    `, [request_id, userId]);
  }

  return result.rows[0];
};

const updateSchedule = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.scheduled_date !== undefined) {
    fields.push(`scheduled_date = $${paramIndex++}`);
    values.push(data.scheduled_date);
  }
  if (data.scheduled_time_from !== undefined) {
    fields.push(`scheduled_time_from = $${paramIndex++}`);
    values.push(data.scheduled_time_from);
  }
  if (data.scheduled_time_to !== undefined) {
    fields.push(`scheduled_time_to = $${paramIndex++}`);
    values.push(data.scheduled_time_to);
  }
  if (data.technician_id !== undefined) {
    fields.push(`technician_id = $${paramIndex++}`);
    values.push(data.technician_id);
  }
  if (data.visit_address !== undefined) {
    fields.push(`visit_address = $${paramIndex++}`);
    values.push(data.visit_address);
  }
  if (data.visit_reference !== undefined) {
    fields.push(`visit_reference = $${paramIndex++}`);
    values.push(data.visit_reference);
  }
  if (data.district !== undefined) {
    fields.push(`district = $${paramIndex++}`);
    values.push(data.district);
  }
  if (data.notes !== undefined) {
    fields.push(`notes = $${paramIndex++}`);
    values.push(data.notes);
  }
  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }
  if (data.customer_confirmed !== undefined) {
    fields.push(`customer_confirmed = $${paramIndex++}`);
    values.push(data.customer_confirmed);
  }
  if (data.confirmation_datetime !== undefined) {
    fields.push(`confirmation_datetime = $${paramIndex++}`);
    values.push(data.confirmation_datetime);
  }

  if (fields.length === 0) {
    throw new Error('No hay campos para actualizar');
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE maintenance_schedules
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING *
  `;
  const result = await pool.query(query, values);
  return result.rows[0];
};

const deleteSchedule = async (id, userId) => {
  const query = `
    UPDATE maintenance_schedules
    SET status = 'CANCELADA',
        cancellation_reason = 'Cancelado por usuario',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

/**
 * MAINTENANCE SERVICES (Registro de servicios realizados)
 * Campos correctos según schema
 */

/**
 * Generar número de servicio único
 */
const generateServiceNumber = async () => {
  const year = new Date().getFullYear();
  const prefix = `SV${year}`;

  const query = `
    SELECT service_number FROM maintenance_services
    WHERE service_number LIKE $1
    ORDER BY service_number DESC
    LIMIT 1
  `;
  const result = await pool.query(query, [`${prefix}%`]);

  let nextNumber = 1;
  if (result.rows.length > 0) {
    const lastNumber = parseInt(result.rows[0].service_number.replace(prefix, ''));
    nextNumber = lastNumber + 1;
  }

  return `${prefix}${nextNumber.toString().padStart(5, '0')}`;
};

const getAllServices = async (filters = {}) => {
  const { page = 1, limit = 20, customer_id, technician_id, date_from, date_to, result: serviceResult } = filters;
  const offset = (page - 1) * limit;

  let query = `
    SELECT
      msv.id,
      msv.schedule_id,
      msv.customer_id,
      msv.service_number,
      u.full_name as customer_name,
      u.phone as customer_phone,
      cust.address as customer_address,
      cust.district as customer_district,
      msv.service_type,
      msv.work_description,
      msv.findings,
      msv.actions_taken,
      msv.recommendations,
      msv.equipment_checked,
      msv.parts_replaced,
      msv.result,
      msv.follow_up_required,
      msv.follow_up_notes,
      msv.next_maintenance_date,
      msv.arrival_datetime,
      msv.departure_datetime,
      msv.completion_datetime,
      msv.duration_minutes,
      msv.technician_id,
      tech.full_name as technician_name,
      msv.labor_cost,
      msv.parts_cost,
      msv.total_cost,
      msv.is_warranty,
      msv.photos,
      msv.status,
      msv.date_time_registration
    FROM maintenance_services msv
    JOIN customers cust ON msv.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users tech ON msv.technician_id = tech.id
    WHERE msv.status = 'active'
  `;
  const params = [];
  let paramIndex = 1;

  if (customer_id) {
    query += ` AND msv.customer_id = $${paramIndex++}`;
    params.push(customer_id);
  }

  if (technician_id) {
    query += ` AND msv.technician_id = $${paramIndex++}`;
    params.push(technician_id);
  }

  if (date_from) {
    query += ` AND DATE(msv.completion_datetime) >= $${paramIndex++}`;
    params.push(date_from);
  }

  if (date_to) {
    query += ` AND DATE(msv.completion_datetime) <= $${paramIndex++}`;
    params.push(date_to);
  }

  if (serviceResult) {
    query += ` AND msv.result = $${paramIndex++}`;
    params.push(serviceResult);
  }

  const countQuery = query.replace(/SELECT[\s\S]*?FROM/, 'SELECT COUNT(*) FROM');
  const countResult = await pool.query(countQuery, params);
  const total = parseInt(countResult.rows[0].count);

  query += ` ORDER BY msv.completion_datetime DESC NULLS LAST LIMIT $${paramIndex++} OFFSET $${paramIndex}`;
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

const getServiceById = async (id) => {
  const query = `
    SELECT
      msv.*,
      u.full_name as customer_name,
      u.phone as customer_phone,
      cust.address,
      cust.district,
      tech.full_name as technician_name,
      ms.schedule_number,
      ms.scheduled_date
    FROM maintenance_services msv
    JOIN customers cust ON msv.customer_id = cust.id
    JOIN users u ON cust.user_id = u.id
    LEFT JOIN users tech ON msv.technician_id = tech.id
    LEFT JOIN maintenance_schedules ms ON msv.schedule_id = ms.id
    WHERE msv.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

const createService = async (data, userId) => {
  const {
    schedule_id,
    customer_id,
    technician_id,
    service_type,
    work_description,
    findings,
    actions_taken,
    recommendations,
    equipment_checked,
    parts_replaced,
    result,
    follow_up_required,
    follow_up_notes,
    next_maintenance_date,
    arrival_datetime,
    departure_datetime,
    completion_datetime,
    customer_signature,
    photos,
    labor_cost,
    parts_cost,
    is_warranty
  } = data;

  const serviceNumber = await generateServiceNumber();
  const totalCost = (parseFloat(labor_cost) || 0) + (parseFloat(parts_cost) || 0);

  // Calcular duración si hay arrival y completion
  let durationMinutes = null;
  if (arrival_datetime && completion_datetime) {
    const arrival = new Date(arrival_datetime);
    const completion = new Date(completion_datetime);
    durationMinutes = Math.round((completion - arrival) / 60000);
  }

  const query = `
    INSERT INTO maintenance_services (
      schedule_id, customer_id, technician_id, service_number,
      service_type, work_description, findings, actions_taken,
      recommendations, equipment_checked, parts_replaced, result,
      follow_up_required, follow_up_notes, next_maintenance_date,
      arrival_datetime, departure_datetime, completion_datetime,
      duration_minutes, customer_signature, photos,
      labor_cost, parts_cost, total_cost, is_warranty,
      status, user_id_registration
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
      $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25,
      'active', $26
    )
    RETURNING *
  `;
  const result2 = await pool.query(query, [
    schedule_id || null,
    customer_id,
    technician_id || userId,
    serviceNumber,
    service_type,
    work_description,
    findings || null,
    actions_taken || null,
    recommendations || null,
    JSON.stringify(equipment_checked || []),
    JSON.stringify(parts_replaced || []),
    result || 'OK',
    follow_up_required || false,
    follow_up_notes || null,
    next_maintenance_date || null,
    arrival_datetime || null,
    departure_datetime || null,
    completion_datetime || new Date(),
    durationMinutes,
    customer_signature || null,
    JSON.stringify(photos || []),
    labor_cost || 0,
    parts_cost || 0,
    totalCost,
    is_warranty || false,
    userId
  ]);
  return result2.rows[0];
};

const updateService = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  const allowedFields = [
    'service_type', 'work_description', 'findings', 'actions_taken',
    'recommendations', 'equipment_checked', 'parts_replaced', 'result',
    'follow_up_required', 'follow_up_notes', 'next_maintenance_date',
    'arrival_datetime', 'departure_datetime', 'completion_datetime',
    'duration_minutes', 'customer_signature', 'photos',
    'labor_cost', 'parts_cost', 'total_cost', 'is_warranty', 'status'
  ];

  for (const field of allowedFields) {
    if (data[field] !== undefined) {
      let value = data[field];
      // JSON stringify para arrays/objects
      if (['equipment_checked', 'parts_replaced', 'photos'].includes(field) && typeof value !== 'string') {
        value = JSON.stringify(value);
      }
      fields.push(`${field} = $${paramIndex++}`);
      values.push(value);
    }
  }

  if (fields.length === 0) {
    throw new Error('No hay campos para actualizar');
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE maintenance_services
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING *
  `;
  const result = await pool.query(query, values);
  return result.rows[0];
};

const deleteService = async (id, userId) => {
  const query = `
    UPDATE maintenance_services
    SET status = 'deleted',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [id, userId]);
  return result.rows[0];
};

/**
 * Obtener técnicos/repartidores disponibles para asignar
 */
const getAvailableTechnicians = async () => {
  const query = `
    SELECT
      u.id,
      u.full_name,
      u.phone,
      u.email,
      r.name as role_name,
      (
        SELECT COUNT(*) FROM maintenance_schedules ms
        WHERE ms.technician_id = u.id
          AND ms.scheduled_date = CURRENT_DATE
          AND ms.status NOT IN ('COMPLETADA', 'COMPLETADO', 'CANCELADA', 'CANCELADO')
      ) as pending_today
    FROM users u
    JOIN roles r ON u.role_id = r.id
    WHERE u.status = 'active'
      AND UPPER(r.code) IN ('REPARTIDOR', 'TECNICO')
    ORDER BY pending_today ASC, u.full_name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Estadísticas de mantenimiento
 */
const getMaintenanceStats = async () => {
  const query = `
    SELECT
      (SELECT COUNT(*) FROM maintenance_requests WHERE status = 'PENDIENTE') as pending_requests,
      (SELECT COUNT(*) FROM maintenance_schedules WHERE status = 'PROGRAMADA' AND scheduled_date >= CURRENT_DATE) as scheduled_count,
      (SELECT COUNT(*) FROM maintenance_schedules WHERE status = 'EN_PROCESO') as in_progress,
      (SELECT COUNT(*) FROM maintenance_services WHERE status = 'active' AND DATE(completion_datetime) = CURRENT_DATE) as completed_today,
      (SELECT COUNT(*) FROM maintenance_services WHERE status = 'active' AND DATE(completion_datetime) >= DATE_TRUNC('month', CURRENT_DATE)) as completed_this_month
  `;
  const result = await pool.query(query);
  return result.rows[0];
};

module.exports = {
  // Requests (solo lectura, las crea el cliente desde el portal)
  getAllRequests,
  getRequestById,
  // Schedules
  getAllSchedules,
  getScheduleById,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  // Services
  getAllServices,
  getServiceById,
  createService,
  updateService,
  deleteService,
  // Extras
  getAvailableTechnicians,
  getMaintenanceStats
};
