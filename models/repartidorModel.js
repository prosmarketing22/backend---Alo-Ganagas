const pool = require('../config/db');
const emptyContainerStock = require('./emptyContainerStockModel');

/**
 * Obtener resumen diario del repartidor
 * Incluye: entregas del día, cobros realizados, mantenimientos asignados
 */
const getDailySummary = async (delivererId, date = null) => {
  const targetDate = date || new Date().toISOString().split('T')[0];

  const query = `
    SELECT
      -- Entregas completadas hoy
      COUNT(CASE WHEN o.order_status = 'ENTREGADO'
        AND DATE(o.delivery_datetime) = $2 THEN 1 END) AS completed_today,
      -- Entregas pendientes (asignadas al repartidor)
      COUNT(CASE WHEN o.order_status IN ('ASIGNADO', 'EN_CAMINO') THEN 1 END) AS pending_deliveries,

      -- Cobros del día (total cobrado)
      SUM(CASE WHEN o.order_status = 'ENTREGADO'
        AND DATE(o.delivery_datetime) = $2
        AND o.payment_method != 'CREDITO' THEN o.amount_paid ELSE 0 END) AS total_cobrado,

      -- Ventas a crédito del día
      SUM(CASE WHEN o.order_status = 'ENTREGADO'
        AND DATE(o.delivery_datetime) = $2
        AND o.is_credit = true THEN o.total ELSE 0 END) AS total_credito,

      -- Mantenimientos programados para hoy
      (SELECT COUNT(*) FROM maintenance_schedules ms
       WHERE ms.technician_id = $1
       AND DATE(ms.scheduled_date) = $2
       AND ms.status IN ('PROGRAMADA', 'EN_PROCESO')) AS scheduled_maintenance

    FROM orders o
    WHERE o.deliverer_id = $1 AND o.status = 1
  `;

  // Consulta separada para préstamos pendientes (envases por cobrar)
  const loansQuery = `
    SELECT COUNT(DISTINCT cl.customer_id) AS pending_loans
    FROM customer_loans cl
    WHERE cl.status = 1
      AND cl.debt_type = 'NOS_DEBEN'
      AND (cl.quantity - cl.quantity_returned) > 0
  `;

  const [ordersResult, loansResult] = await Promise.all([
    pool.query(query, [delivererId, targetDate]),
    pool.query(loansQuery)
  ]);

  return {
    fecha: targetDate,
    pending_deliveries: parseInt(ordersResult.rows[0].pending_deliveries) || 0,
    pending_loans: parseInt(loansResult.rows[0].pending_loans) || 0,
    scheduled_maintenance: parseInt(ordersResult.rows[0].scheduled_maintenance) || 0,
    completed_today: parseInt(ordersResult.rows[0].completed_today) || 0,
    total_cobrado: parseFloat(ordersResult.rows[0].total_cobrado) || 0,
    total_credito: parseFloat(ordersResult.rows[0].total_credito) || 0
  };
};

/**
 * Obtener préstamos pendientes agrupados por cliente
 */
const getPendingLoans = async () => {
  const query = `
    SELECT
      cl.customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.address,
      c.reference,
      c.latitude,
      c.longitude,
      cl.container_type,
      SUM(cl.quantity - cl.quantity_returned) AS cantidad_pendiente,
      MIN(cl.date_time_register) AS fecha_prestamo_mas_antiguo
    FROM customer_loans cl
    JOIN customers c ON cl.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE cl.status = 1
      AND cl.debt_type = 'NOS_DEBEN'
      AND (cl.quantity - cl.quantity_returned) > 0
    GROUP BY cl.customer_id, u.full_name, u.phone, c.address, c.reference,
             c.latitude, c.longitude, cl.container_type
    ORDER BY u.full_name, cl.container_type
  `;

  const result = await pool.query(query);

  const customerLoans = {};

  result.rows.forEach(row => {
    if (!customerLoans[row.customer_id]) {
      customerLoans[row.customer_id] = {
        customer_id: row.customer_id,
        customer_name: row.customer_name,
        customer_phone: row.customer_phone,
        address: row.address,
        reference: row.reference,
        latitude: row.latitude,
        longitude: row.longitude,
        prestamos: []
      };
    }

    customerLoans[row.customer_id].prestamos.push({
      container_type: row.container_type,
      cantidad_pendiente: parseInt(row.cantidad_pendiente),
      fecha_prestamo_mas_antiguo: row.fecha_prestamo_mas_antiguo
    });
  });

  return Object.values(customerLoans);
};

/**
 * Buscar préstamos por término de búsqueda (nombre de cliente o producto)
 */
const searchLoans = async (searchTerm) => {
  const query = `
    SELECT
      cl.customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      c.address,
      c.reference,
      cl.container_type,
      SUM(cl.quantity - cl.quantity_returned) AS cantidad_pendiente,
      MIN(cl.date_time_register) AS fecha_prestamo_mas_antiguo
    FROM customer_loans cl
    JOIN customers c ON cl.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE cl.status = 1
      AND cl.debt_type = 'NOS_DEBEN'
      AND (cl.quantity - cl.quantity_returned) > 0
      AND (u.full_name ILIKE $1 OR u.phone ILIKE $1)
    GROUP BY cl.customer_id, u.full_name, u.phone, c.address, c.reference,
             cl.container_type
    ORDER BY u.full_name, cl.container_type
  `;

  const result = await pool.query(query, [`%${searchTerm}%`]);

  const customerLoans = {};

  result.rows.forEach(row => {
    if (!customerLoans[row.customer_id]) {
      customerLoans[row.customer_id] = {
        customer_id: row.customer_id,
        customer_name: row.customer_name,
        customer_phone: row.customer_phone,
        address: row.address,
        reference: row.reference,
        prestamos: []
      };
    }

    customerLoans[row.customer_id].prestamos.push({
      container_type: row.container_type,
      cantidad_pendiente: parseInt(row.cantidad_pendiente),
      fecha_prestamo_mas_antiguo: row.fecha_prestamo_mas_antiguo
    });
  });

  return Object.values(customerLoans);
};

/**
 * Obtener almacenes activos para devolución de envases
 */
const getActiveWarehouses = async () => {
  const query = `
    SELECT id, name, address, is_main
    FROM warehouses
    WHERE status = 'active'
    ORDER BY is_main DESC, name ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Registrar devolución de préstamos con selección de almacén
 */
const registerLoanReturn = async (customerId, returns, notes, userId, warehouseId = null) => {
  if (!returns || returns.length === 0) {
    throw new Error('Debe especificar al menos un tipo de envase a devolver');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    if (warehouseId) {
      const warehouseCheck = await client.query(
        `SELECT id FROM warehouses WHERE id = $1 AND status = 'active'`,
        [warehouseId]
      );
      if (warehouseCheck.rows.length === 0) {
        throw new Error('El almacén seleccionado no existe o no está activo');
      }
    }

    const returnedItems = [];

    for (const item of returns) {
      const { container_type, quantity_returned } = item;

      if (quantity_returned <= 0) {
        throw new Error('La cantidad devuelta debe ser mayor a cero');
      }

      if (!container_type || !['BALON_GAS', 'BIDON_AGUA'].includes(container_type)) {
        throw new Error('Tipo de envase inválido');
      }

      const loansQuery = `
        SELECT id, quantity, quantity_returned
        FROM customer_loans
        WHERE customer_id = $1
          AND container_type = $2
          AND debt_type = 'NOS_DEBEN'
          AND (quantity - quantity_returned) > 0
          AND status = 1
        ORDER BY date_time_register ASC
      `;
      const loansResult = await client.query(loansQuery, [customerId, container_type]);

      if (loansResult.rows.length === 0) {
        const label = container_type === 'BALON_GAS' ? 'balones de gas' : 'bidones de agua';
        throw new Error(`No hay préstamos pendientes de ${label}`);
      }

      let remainingToReturn = quantity_returned;

      for (const loan of loansResult.rows) {
        if (remainingToReturn <= 0) break;

        const pendingQty = loan.quantity - loan.quantity_returned;
        const qtyToApply = Math.min(remainingToReturn, pendingQty);

        await client.query(`
          UPDATE customer_loans
          SET quantity_returned = quantity_returned + $1,
              user_id_modification = $2,
              date_time_modification = NOW()
          WHERE id = $3
        `, [qtyToApply, userId, loan.id]);

        await client.query(`
          INSERT INTO customer_loan_returns (
            customer_loan_id, customer_id, quantity_returned, returned_by,
            warehouse_id, notes, status, user_id_registration, date_time_registration
          ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, NOW())
        `, [loan.id, customerId, qtyToApply, userId, warehouseId, notes, userId]);

        remainingToReturn -= qtyToApply;
      }

      if (remainingToReturn > 0) {
        const label = container_type === 'BALON_GAS' ? 'balones de gas' : 'bidones de agua';
        throw new Error(`Cantidad devuelta excede el préstamo pendiente de ${label}`);
      }

      if (warehouseId) {
        await emptyContainerStock.increment(container_type, warehouseId, quantity_returned, client);
      }

      returnedItems.push({
        container_type,
        quantity_returned,
        warehouse_id: warehouseId
      });
    }

    await client.query('COMMIT');

    return {
      success: true,
      message: 'Devolución registrada exitosamente',
      returned_items: returnedItems
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener historial de préstamos de un cliente
 */
const getCustomerLoanHistory = async (customerId, limit = 20) => {
  const query = `
    SELECT
      cl.id,
      cl.container_type,
      cl.quantity,
      cl.quantity_returned,
      (cl.quantity - cl.quantity_returned) AS pendiente,
      cl.debt_type,
      cl.order_id,
      o.order_number,
      cl.notes,
      cl.date_time_register AS fecha_prestamo,
      cl.status
    FROM customer_loans cl
    LEFT JOIN orders o ON cl.order_id = o.id
    WHERE cl.customer_id = $1 AND cl.status = 1
    ORDER BY cl.date_time_register DESC
    LIMIT $2
  `;

  const result = await pool.query(query, [customerId, limit]);
  return result.rows;
};

/**
 * Obtener mantenimientos programados del técnico
 */
const getMySchedules = async (technicianId, date = null) => {
  // Si no se especifica fecha, mostrar todos los activos
  const query = `
    SELECT
      ms.id,
      ms.request_id,
      ms.scheduled_date,
      ms.scheduled_time_from,
      ms.scheduled_time_to,
      ms.status AS schedule_status,
      mr.priority,
      ms.notes AS schedule_notes,
      mr.request_number,
      ms.customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      ms.visit_address AS address,
      ms.visit_reference AS reference,
      ms.latitude,
      ms.longitude,
      mr.request_type AS service_type,
      mr.description AS request_description
    FROM maintenance_schedules ms
    JOIN maintenance_requests mr ON ms.request_id = mr.id
    JOIN customers c ON ms.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE ms.technician_id = $1
      AND ms.status NOT IN ('CANCELADO', 'CANCELADA')
      ${date ? 'AND ms.scheduled_date = $2' : ''}
    ORDER BY
      CASE WHEN ms.status = 'EN_PROCESO' THEN 0 ELSE 1 END,
      ms.scheduled_date DESC,
      ms.scheduled_time_from
  `;

  const params = date ? [technicianId, date] : [technicianId];
  const result = await pool.query(query, params);
  return result.rows;
};

/**
 * Iniciar servicio de mantenimiento (registrar llegada)
 */
const startService = async (scheduleId, technicianId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el schedule existe, pertenece al técnico y obtener datos del request
    const scheduleQuery = `
      SELECT ms.id, ms.request_id, ms.status, ms.schedule_number,
             ms.customer_id, mr.request_type AS service_type, mr.description,
             c.user_id AS customer_user_id, u.full_name AS customer_name
      FROM maintenance_schedules ms
      JOIN maintenance_requests mr ON ms.request_id = mr.id
      JOIN customers c ON ms.customer_id = c.id
      JOIN users u ON c.user_id = u.id
      WHERE ms.id = $1 AND ms.technician_id = $2
        AND ms.status NOT IN ('CANCELADO', 'COMPLETADO')
    `;
    const scheduleResult = await client.query(scheduleQuery, [scheduleId, technicianId]);

    if (scheduleResult.rows.length === 0) {
      throw new Error('Programación de mantenimiento no encontrada o no autorizada');
    }

    const schedule = scheduleResult.rows[0];

    if (schedule.status === 'COMPLETADO' || schedule.status === 'CANCELADO') {
      throw new Error('Esta programación ya fue completada o cancelada');
    }

    // Actualizar estado del schedule
    await client.query(`
      UPDATE maintenance_schedules
      SET status = 'EN_PROCESO',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [scheduleId, technicianId]);

    // Verificar si ya existe un servicio activo para este schedule
    const existingServiceQuery = `
      SELECT id FROM maintenance_services
      WHERE schedule_id = $1 AND status = 'active'
    `;
    const existingServiceResult = await client.query(existingServiceQuery, [scheduleId]);

    let serviceId;

    if (existingServiceResult.rows.length > 0) {
      // Ya existe un servicio, actualizar hora de llegada si no tiene
      serviceId = existingServiceResult.rows[0].id;

      await client.query(`
        UPDATE maintenance_services
        SET arrival_datetime = COALESCE(arrival_datetime, NOW()),
            user_id_modification = $2,
            date_time_modification = NOW()
        WHERE id = $1
      `, [serviceId, technicianId]);
    } else {
      // Crear nuevo servicio con campos requeridos
      const createServiceQuery = `
        INSERT INTO maintenance_services (
          schedule_id, customer_id, technician_id,
          service_type, work_description, result,
          arrival_datetime, status, user_id_registration
        ) VALUES ($1, $2, $3, $4, $5, 'PENDIENTE', NOW(), 'active', $6)
        RETURNING id
      `;
      const createResult = await client.query(createServiceQuery, [
        scheduleId,
        schedule.customer_id,
        technicianId,
        schedule.service_type || 'GENERAL',
        schedule.description || 'Servicio de mantenimiento programado',
        technicianId
      ]);

      serviceId = createResult.rows[0].id;
    }

    await client.query('COMMIT');

    // Enviar notificacion sonora y visual al cliente (igual que llegada de pedido)
    try {
      const notificationService = require('../services/notificationService');

      await notificationService.create({
        user_id: schedule.customer_user_id,
        title: 'El tecnico ha llegado',
        message: `El tecnico ha llegado a tu domicilio para el mantenimiento. Por favor, preparate para recibirlo.`,
        notification_type: 'MANTENIMIENTO',
        reference_id: scheduleId,
        reference_type: 'maintenance_schedule',
        is_urgent: true
      }, technicianId);

      // Notificar via WebSocket (evento delivery_arrived para reutilizar el toast del frontend)
      await notificationService.notifyMaintenanceArrival({
        schedule_id: scheduleId,
        schedule_number: schedule.schedule_number,
        customer_user_id: schedule.customer_user_id,
        customer_name: schedule.customer_name
      });
    } catch (notifErr) {
      console.error('Error enviando notificacion de llegada de mantenimiento:', notifErr);
    }

    return {
      success: true,
      message: 'Llegada registrada y cliente notificado',
      service_id: serviceId
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Completar servicio de mantenimiento
 */
const completeService = async (scheduleId, technicianId, serviceData) => {
  const {
    findings = '',
    actions_taken = '',
    recommendations = '',
    equipment_checked = [],
    parts_replaced = [],
    photos = [],
    customer_signature,
    result = 'EXITOSO',
    follow_up_required = false,
    follow_up_notes = ''
  } = serviceData;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el schedule existe y pertenece al técnico
    const scheduleQuery = `
      SELECT ms.id, ms.request_id, ms.customer_id,
             mr.request_type AS service_type, mr.description
      FROM maintenance_schedules ms
      JOIN maintenance_requests mr ON ms.request_id = mr.id
      WHERE ms.id = $1 AND ms.technician_id = $2
        AND ms.status NOT IN ('CANCELADO', 'COMPLETADO')
    `;
    const scheduleResult = await client.query(scheduleQuery, [scheduleId, technicianId]);

    if (scheduleResult.rows.length === 0) {
      throw new Error('Programación de mantenimiento no encontrada o no autorizada');
    }

    const schedule = scheduleResult.rows[0];

    // Obtener el servicio existente
    let serviceId;
    const existingServiceQuery = `
      SELECT id, arrival_datetime FROM maintenance_services
      WHERE schedule_id = $1 AND status = 'active'
    `;
    const existingServiceResult = await client.query(existingServiceQuery, [scheduleId]);

    // Calcular duración si hay hora de llegada
    let durationMinutes = null;
    if (existingServiceResult.rows.length > 0 && existingServiceResult.rows[0].arrival_datetime) {
      const arrivalTime = new Date(existingServiceResult.rows[0].arrival_datetime);
      const now = new Date();
      durationMinutes = Math.round((now - arrivalTime) / 60000);
    }

    if (existingServiceResult.rows.length > 0) {
      serviceId = existingServiceResult.rows[0].id;

      // Actualizar servicio existente
      await client.query(`
        UPDATE maintenance_services
        SET departure_datetime = NOW(),
            completion_datetime = NOW(),
            duration_minutes = $2,
            result = $3,
            findings = $4,
            actions_taken = $5,
            recommendations = $6,
            equipment_checked = $7,
            parts_replaced = $8,
            photos = $9,
            customer_signature = $10,
            follow_up_required = $11,
            follow_up_notes = $12,
            user_id_modification = $13,
            date_time_modification = NOW()
        WHERE id = $1
      `, [
        serviceId, durationMinutes, result, findings, actions_taken, recommendations,
        JSON.stringify(equipment_checked), JSON.stringify(parts_replaced),
        JSON.stringify(photos), customer_signature, follow_up_required,
        follow_up_notes, technicianId
      ]);
    } else {
      // Crear nuevo servicio completo (caso raro, debería haberse iniciado primero)
      const createServiceQuery = `
        INSERT INTO maintenance_services (
          schedule_id, customer_id, technician_id, service_type, work_description,
          arrival_datetime, departure_datetime, completion_datetime,
          result, findings, actions_taken, recommendations,
          equipment_checked, parts_replaced, photos, customer_signature,
          follow_up_required, follow_up_notes,
          status, user_id_registration
        ) VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), NOW(), $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'active', $16)
        RETURNING id
      `;
      const createResult = await client.query(createServiceQuery, [
        scheduleId, schedule.customer_id, technicianId,
        schedule.service_type || 'GENERAL',
        schedule.description || 'Servicio de mantenimiento',
        result, findings, actions_taken, recommendations,
        JSON.stringify(equipment_checked), JSON.stringify(parts_replaced),
        JSON.stringify(photos), customer_signature,
        follow_up_required, follow_up_notes, technicianId
      ]);

      serviceId = createResult.rows[0].id;
    }

    // Actualizar estado del schedule
    await client.query(`
      UPDATE maintenance_schedules
      SET status = 'COMPLETADO',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [scheduleId, technicianId]);

    // Actualizar estado del request original
    await client.query(`
      UPDATE maintenance_requests
      SET status = 'COMPLETADO',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [schedule.request_id, technicianId]);

    await client.query('COMMIT');

    return {
      success: true,
      message: 'Servicio completado exitosamente',
      service_id: serviceId,
      duration_minutes: durationMinutes
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Obtener solicitudes de mantenimiento pendientes (creadas por clientes)
 * Unica fuente de verdad: maintenance_requests con status PENDIENTE
 */
const getAvailableSchedules = async () => {
  const query = `
    SELECT
      mr.id,
      mr.request_number,
      mr.customer_id,
      u.full_name AS customer_name,
      u.phone AS customer_phone,
      CONCAT(c.address, ', ', c.district) AS address,
      c.reference,
      c.district,
      c.latitude,
      c.longitude,
      mr.request_type AS service_type,
      mr.description AS request_description,
      mr.priority,
      mr.request_datetime AS request_date
    FROM maintenance_requests mr
    JOIN customers c ON mr.customer_id = c.id
    JOIN users u ON c.user_id = u.id
    WHERE mr.status = 'PENDIENTE'
    ORDER BY
      CASE mr.priority
        WHEN 'URGENTE' THEN 1
        WHEN 'ALTA' THEN 2
        WHEN 'NORMAL' THEN 3
        ELSE 4
      END,
      mr.request_datetime ASC
  `;
  const result = await pool.query(query);
  return result.rows;
};

/**
 * Autoasignacion de mantenimiento por repartidor
 * Recibe el ID de una maintenance_request en estado PENDIENTE,
 * crea un schedule y actualiza el status de la request a ASIGNADO
 */
const selfAssignSchedule = async (requestId, technicianId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar que el usuario es repartidor activo
    const techQuery = `
      SELECT u.id, u.full_name FROM users u
      JOIN roles r ON u.role_id = r.id
      WHERE u.id = $1 AND r.code = 'REPARTIDOR' AND u.status = 'active'
    `;
    const techResult = await client.query(techQuery, [technicianId]);

    if (techResult.rows.length === 0) {
      throw new Error('No tienes permisos de repartidor o tu cuenta esta inactiva');
    }

    // Verificar que la solicitud existe y esta PENDIENTE
    const requestQuery = `
      SELECT mr.id, mr.customer_id, mr.request_type, mr.description,
             c.address, c.district, c.reference, c.latitude, c.longitude,
             u.full_name AS customer_name
      FROM maintenance_requests mr
      JOIN customers c ON mr.customer_id = c.id
      JOIN users u ON c.user_id = u.id
      WHERE mr.id = $1 AND mr.status = 'PENDIENTE'
    `;
    const requestResult = await client.query(requestQuery, [requestId]);

    if (requestResult.rows.length === 0) {
      throw new Error('Solicitud no encontrada o ya fue tomada por otro tecnico');
    }

    const request = requestResult.rows[0];

    // Generar numero de schedule
    const year = new Date().getFullYear();
    const prefix = `MS${year}`;
    const scheduleNumQuery = `
      SELECT schedule_number FROM maintenance_schedules
      WHERE schedule_number LIKE $1
      ORDER BY schedule_number DESC LIMIT 1
    `;
    const scheduleNumResult = await client.query(scheduleNumQuery, [`${prefix}%`]);
    let nextNum = 1;
    if (scheduleNumResult.rows.length > 0) {
      nextNum = parseInt(scheduleNumResult.rows[0].schedule_number.replace(prefix, '')) + 1;
    }
    const scheduleNumber = `${prefix}${nextNum.toString().padStart(5, '0')}`;

    // Crear maintenance_schedule asignado al repartidor
    const visitAddress = request.address
      ? `${request.address}, ${request.district}`
      : request.district;

    const createScheduleQuery = `
      INSERT INTO maintenance_schedules (
        request_id, customer_id, technician_id, schedule_number, scheduled_date,
        status, visit_address, visit_reference, district, latitude, longitude,
        date_time_registration, user_id_registration
      ) VALUES ($1, $2, $3, $4, CURRENT_DATE, 'PROGRAMADA', $5, $6, $7, $8, $9, NOW(), $3)
      RETURNING *
    `;
    const scheduleResult = await client.query(createScheduleQuery, [
      requestId, request.customer_id, technicianId, scheduleNumber,
      visitAddress, request.reference, request.district,
      request.latitude, request.longitude
    ]);

    // Actualizar la solicitud a ASIGNADO
    await client.query(`
      UPDATE maintenance_requests
      SET status = 'ASIGNADO',
          user_id_modification = $2,
          date_time_modification = NOW()
      WHERE id = $1
    `, [requestId, technicianId]);

    await client.query('COMMIT');
    return scheduleResult.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = {
  getDailySummary,
  getPendingLoans,
  searchLoans,
  registerLoanReturn,
  getCustomerLoanHistory,
  getActiveWarehouses,
  getMySchedules,
  startService,
  completeService,
  getAvailableSchedules,
  selfAssignSchedule
};
