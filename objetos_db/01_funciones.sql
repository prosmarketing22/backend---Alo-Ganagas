-- ============================================
-- FUNCIONES DE BASE DE DATOS - db_alo_ganagas
-- Ejecutar ANTES de los triggers
-- ============================================

-- 1. Función para generar código de referido
CREATE OR REPLACE FUNCTION generate_referral_code()
RETURNS TRIGGER AS $$
BEGIN
  -- Genera codigo formato ALO-XXXXX (5 digitos para soportar hasta 99999 clientes)
  -- El codigo se basa en el ID que es unico y autoincremental
  NEW.referral_code := 'ALO-' || LPAD(NEW.id::TEXT, 5, '0');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Función para generar número de solicitud de mantenimiento
CREATE OR REPLACE FUNCTION generate_maintenance_request_number()
RETURNS TRIGGER AS $$
DECLARE
    today_date TEXT;
    sequence_num INTEGER;
    new_number TEXT;
BEGIN
    today_date := TO_CHAR(NOW(), 'YYYYMMDD');

    SELECT COALESCE(MAX(
        CAST(SUBSTRING(request_number FROM 'MNT-' || today_date || '-(\d+)') AS INTEGER)
    ), 0) + 1
    INTO sequence_num
    FROM maintenance_requests
    WHERE request_number LIKE 'MNT-' || today_date || '-%';

    new_number := 'MNT-' || today_date || '-' || LPAD(sequence_num::TEXT, 3, '0');
    NEW.request_number := new_number;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 3. Función para generar número de programación de mantenimiento
CREATE OR REPLACE FUNCTION generate_maintenance_schedule_number()
RETURNS TRIGGER AS $$
DECLARE
    today_date TEXT;
    sequence_num INTEGER;
    new_number TEXT;
BEGIN
    today_date := TO_CHAR(NOW(), 'YYYYMMDD');

    SELECT COALESCE(MAX(
        CAST(SUBSTRING(schedule_number FROM 'SCH-' || today_date || '-(\d+)') AS INTEGER)
    ), 0) + 1
    INTO sequence_num
    FROM maintenance_schedules
    WHERE schedule_number LIKE 'SCH-' || today_date || '-%';

    new_number := 'SCH-' || today_date || '-' || LPAD(sequence_num::TEXT, 3, '0');
    NEW.schedule_number := new_number;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 4. Función para generar número de servicio de mantenimiento
CREATE OR REPLACE FUNCTION generate_maintenance_service_number()
RETURNS TRIGGER AS $$
DECLARE
    today_date TEXT;
    sequence_num INTEGER;
    new_number TEXT;
BEGIN
    today_date := TO_CHAR(NOW(), 'YYYYMMDD');

    SELECT COALESCE(MAX(
        CAST(SUBSTRING(service_number FROM 'SRV-' || today_date || '-(\d+)') AS INTEGER)
    ), 0) + 1
    INTO sequence_num
    FROM maintenance_services
    WHERE service_number LIKE 'SRV-' || today_date || '-%';

    new_number := 'SRV-' || today_date || '-' || LPAD(sequence_num::TEXT, 3, '0');
    NEW.service_number := new_number;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 5. Función para actualizar estado de solicitud cuando se programa
CREATE OR REPLACE FUNCTION update_request_status_on_schedule()
RETURNS TRIGGER AS $$
BEGIN
    -- Cuando se crea una programacion, actualizar estado de solicitud a PROGRAMADA
    IF TG_OP = 'INSERT' AND NEW.request_id IS NOT NULL THEN
        UPDATE maintenance_requests
        SET status = 'PROGRAMADA',
            scheduled_datetime = NEW.scheduled_date + COALESCE(NEW.scheduled_time_from, '00:00'::TIME),
            user_id_modification = NEW.user_id_registration,
            date_time_modification = NOW()
        WHERE id = NEW.request_id
          AND status = 'PENDIENTE';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 6. Función para actualizar cliente cuando se completa un servicio
CREATE OR REPLACE FUNCTION update_customer_on_service_complete()
RETURNS TRIGGER AS $$
BEGIN
    -- Cuando se completa un servicio exitosamente
    IF NEW.result = 'EXITOSO' THEN
        UPDATE customers
        SET last_maintenance_date = NEW.completion_datetime,
            maintenance_purchase_count = 0,
            can_request_maintenance = FALSE,
            date_time_modification = NOW()
        WHERE id = NEW.customer_id;

        -- Actualizar solicitud relacionada si existe
        IF NEW.schedule_id IS NOT NULL THEN
            UPDATE maintenance_requests mr
            SET status = 'COMPLETADA',
                completed_datetime = NEW.completion_datetime,
                date_time_modification = NOW()
            FROM maintenance_schedules ms
            WHERE ms.id = NEW.schedule_id
              AND mr.id = ms.request_id;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 7. Función para generar número de caja registradora
CREATE OR REPLACE FUNCTION generate_cash_register_number()
RETURNS TRIGGER AS $$
DECLARE
    today_str VARCHAR(6);
    seq_num INT;
    new_number VARCHAR(20);
BEGIN
    today_str := TO_CHAR(NEW.open_date, 'YYMMDD');

    SELECT COALESCE(MAX(CAST(SUBSTRING(register_number FROM 11 FOR 3) AS INT)), 0) + 1
    INTO seq_num
    FROM cash_registers
    WHERE register_number LIKE 'CAJA' || today_str || '%';

    new_number := 'CAJA' || today_str || LPAD(seq_num::TEXT, 3, '0');
    NEW.register_number := new_number;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================
-- FIN DE FUNCIONES
-- ============================================
