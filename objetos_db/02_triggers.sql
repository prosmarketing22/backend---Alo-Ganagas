-- ============================================
-- TRIGGERS DE BASE DE DATOS - db_alo_ganagas
-- Ejecutar DESPUÉS de las funciones
-- ============================================

-- 1. Trigger para generar código de referido en customers
DROP TRIGGER IF EXISTS trg_generate_referral_code ON customers;
CREATE TRIGGER trg_generate_referral_code
    BEFORE INSERT ON customers
    FOR EACH ROW
    EXECUTE FUNCTION generate_referral_code();

-- 2. Trigger para generar número de solicitud de mantenimiento
DROP TRIGGER IF EXISTS trg_generate_request_number ON maintenance_requests;
CREATE TRIGGER trg_generate_request_number
    BEFORE INSERT ON maintenance_requests
    FOR EACH ROW
    EXECUTE FUNCTION generate_maintenance_request_number();

-- 3. Trigger para generar número de programación de mantenimiento
DROP TRIGGER IF EXISTS trg_generate_schedule_number ON maintenance_schedules;
CREATE TRIGGER trg_generate_schedule_number
    BEFORE INSERT ON maintenance_schedules
    FOR EACH ROW
    EXECUTE FUNCTION generate_maintenance_schedule_number();

-- 4. Trigger para actualizar solicitud cuando se crea programación
DROP TRIGGER IF EXISTS trg_update_request_on_schedule ON maintenance_schedules;
CREATE TRIGGER trg_update_request_on_schedule
    AFTER INSERT ON maintenance_schedules
    FOR EACH ROW
    EXECUTE FUNCTION update_request_status_on_schedule();

-- 5. Trigger para generar número de servicio de mantenimiento
DROP TRIGGER IF EXISTS trg_generate_service_number ON maintenance_services;
CREATE TRIGGER trg_generate_service_number
    BEFORE INSERT ON maintenance_services
    FOR EACH ROW
    EXECUTE FUNCTION generate_maintenance_service_number();

-- 6. Trigger para actualizar cliente cuando se completa servicio (INSERT)
DROP TRIGGER IF EXISTS trg_update_customer_on_service ON maintenance_services;
CREATE TRIGGER trg_update_customer_on_service
    AFTER INSERT OR UPDATE ON maintenance_services
    FOR EACH ROW
    EXECUTE FUNCTION update_customer_on_service_complete();

-- 7. Trigger para generar número de caja registradora
DROP TRIGGER IF EXISTS trg_generate_cash_register_number ON cash_registers;
CREATE TRIGGER trg_generate_cash_register_number
    BEFORE INSERT ON cash_registers
    FOR EACH ROW
    EXECUTE FUNCTION generate_cash_register_number();

-- ============================================
-- FIN DE TRIGGERS
-- ============================================
