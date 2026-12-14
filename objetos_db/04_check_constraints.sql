-- ============================================
-- CHECK CONSTRAINTS - db_alo_ganagas
-- Restricciones de validación que Prisma no gestiona
-- ============================================

-- ==================== ATTENDANCES ====================
-- Tipos de asistencia permitidos
ALTER TABLE attendances DROP CONSTRAINT IF EXISTS attendances_attendance_type_check;
ALTER TABLE attendances ADD CONSTRAINT attendances_attendance_type_check
CHECK (attendance_type IN ('NORMAL', 'TARDANZA', 'FALTA', 'PERMISO', 'VACACIONES', 'SALIDA_TEMPRANA'));

-- ==================== BANK_ACCOUNTS ====================
-- Tipos de cuenta bancaria
ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS bank_accounts_account_type_check;
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_account_type_check
CHECK (account_type IN ('AHORROS', 'CORRIENTE'));

-- Estado de cuenta bancaria
ALTER TABLE bank_accounts DROP CONSTRAINT IF EXISTS bank_accounts_status_check;
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_status_check
CHECK (status IN ('active', 'inactive'));

-- ==================== BRANDS ====================
-- Tipos de producto para marcas
ALTER TABLE brands DROP CONSTRAINT IF EXISTS chk_brands_product_type;
ALTER TABLE brands ADD CONSTRAINT chk_brands_product_type
CHECK (product_type IN ('BALON_GAS', 'BIDON_AGUA', 'ACCESORIO', 'LIMPIEZA_HOGAR'));

-- ==================== CASH_REGISTER_OBSERVATIONS ====================
-- Tipos de observación
ALTER TABLE cash_register_observations DROP CONSTRAINT IF EXISTS cash_register_observations_observation_type_check;
ALTER TABLE cash_register_observations ADD CONSTRAINT cash_register_observations_observation_type_check
CHECK (observation_type IN ('OBSERVACION', 'JUSTIFICACION', 'NOTA'));

-- ==================== CASH_REGISTERS ====================
-- Estados de caja registradora
ALTER TABLE cash_registers DROP CONSTRAINT IF EXISTS cash_registers_register_status_check;
ALTER TABLE cash_registers ADD CONSTRAINT cash_registers_register_status_check
CHECK (register_status IN ('ABIERTA', 'CERRADA', 'PENDIENTE_APROBACION', 'APROBADA', 'OBSERVADA'));

-- ==================== CUSTOMERS ====================
-- Niveles de lealtad
ALTER TABLE customers DROP CONSTRAINT IF EXISTS chk_customers_loyalty_level;
ALTER TABLE customers ADD CONSTRAINT chk_customers_loyalty_level
CHECK (loyalty_level IN ('BRONCE', 'PLATA', 'ORO'));

-- Tipos de cliente
ALTER TABLE customers DROP CONSTRAINT IF EXISTS chk_customers_type;
ALTER TABLE customers ADD CONSTRAINT chk_customers_type
CHECK (customer_type IN ('PERSONA_NATURAL', 'NEGOCIO'));

-- Estado de cliente
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_status_check;
ALTER TABLE customers ADD CONSTRAINT customers_status_check
CHECK (status IN ('active', 'inactive', 'deleted'));

-- ==================== CYLINDER_EXCHANGES ====================
-- Cantidades no negativas
ALTER TABLE cylinder_exchanges DROP CONSTRAINT IF EXISTS chk_cylinder_exchanges_quantity_expected;
ALTER TABLE cylinder_exchanges ADD CONSTRAINT chk_cylinder_exchanges_quantity_expected
CHECK (quantity_expected >= 0);

ALTER TABLE cylinder_exchanges DROP CONSTRAINT IF EXISTS chk_cylinder_exchanges_quantity_delivered;
ALTER TABLE cylinder_exchanges ADD CONSTRAINT chk_cylinder_exchanges_quantity_delivered
CHECK (quantity_delivered >= 0);

ALTER TABLE cylinder_exchanges DROP CONSTRAINT IF EXISTS chk_cylinder_exchanges_quantity_received;
ALTER TABLE cylinder_exchanges ADD CONSTRAINT chk_cylinder_exchanges_quantity_received
CHECK (quantity_received >= 0);

ALTER TABLE cylinder_exchanges DROP CONSTRAINT IF EXISTS chk_cylinder_exchanges_quantity_extra;
ALTER TABLE cylinder_exchanges ADD CONSTRAINT chk_cylinder_exchanges_quantity_extra
CHECK (quantity_extra_returned >= 0);

-- ==================== MOBILE_WALLET_CONFIGS ====================
-- Estado de configuración de billetera
ALTER TABLE mobile_wallet_configs DROP CONSTRAINT IF EXISTS mobile_wallet_configs_status_check;
ALTER TABLE mobile_wallet_configs ADD CONSTRAINT mobile_wallet_configs_status_check
CHECK (status IN ('active', 'inactive'));

-- ==================== ORDER_PAYMENTS ====================
-- Monto debe ser mayor a 0
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_amount_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_amount_check
CHECK (amount > 0);

-- Métodos de pago permitidos
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_payment_method_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_payment_method_check
CHECK (payment_method IN ('EFECTIVO', 'YAPE', 'PLIN', 'TRANSFERENCIA', 'VALE_FISE', 'FISE', 'CREDITO'));

-- Estado de pago
ALTER TABLE order_payments DROP CONSTRAINT IF EXISTS order_payments_status_check;
ALTER TABLE order_payments ADD CONSTRAINT order_payments_status_check
CHECK (status IN ('active', 'inactive'));

-- ==================== OSINERGMIN_DOCUMENTS ====================
-- Tamaño de archivo (máx 10MB)
ALTER TABLE osinergmin_documents DROP CONSTRAINT IF EXISTS osinergmin_documents_file_size_check;
ALTER TABLE osinergmin_documents ADD CONSTRAINT osinergmin_documents_file_size_check
CHECK (file_size > 0 AND file_size <= 10485760);

-- Tipos MIME permitidos
ALTER TABLE osinergmin_documents DROP CONSTRAINT IF EXISTS osinergmin_documents_mime_type_check;
ALTER TABLE osinergmin_documents ADD CONSTRAINT osinergmin_documents_mime_type_check
CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png'));

-- Estado del documento
ALTER TABLE osinergmin_documents DROP CONSTRAINT IF EXISTS osinergmin_documents_status_check;
ALTER TABLE osinergmin_documents ADD CONSTRAINT osinergmin_documents_status_check
CHECK (status IN ('active', 'inactive'));

-- Longitud mínima del título
ALTER TABLE osinergmin_documents DROP CONSTRAINT IF EXISTS osinergmin_documents_title_check;
ALTER TABLE osinergmin_documents ADD CONSTRAINT osinergmin_documents_title_check
CHECK (length(title) >= 5);

-- ==================== PAYMENT_METHOD_CONFIGS ====================
-- Tipos de método de pago configurables
ALTER TABLE payment_method_configs DROP CONSTRAINT IF EXISTS payment_method_configs_method_type_check;
ALTER TABLE payment_method_configs ADD CONSTRAINT payment_method_configs_method_type_check
CHECK (method_type IN ('YAPE', 'PLIN', 'TRANSFERENCIA', 'VALE_FISE'));

-- Estado de configuración
ALTER TABLE payment_method_configs DROP CONSTRAINT IF EXISTS payment_method_configs_status_check;
ALTER TABLE payment_method_configs ADD CONSTRAINT payment_method_configs_status_check
CHECK (status IN ('active', 'inactive'));

-- ==================== PRODUCT_WAREHOUSE_STOCK ====================
-- Stock disponible no negativo
ALTER TABLE product_warehouse_stock DROP CONSTRAINT IF EXISTS chk_available_stock;
ALTER TABLE product_warehouse_stock ADD CONSTRAINT chk_available_stock
CHECK (available_stock >= 0);

-- ==================== PRODUCTS ====================
-- Tipos de balón
ALTER TABLE products DROP CONSTRAINT IF EXISTS chk_products_balloon_type;
ALTER TABLE products ADD CONSTRAINT chk_products_balloon_type
CHECK (balloon_type IN ('NORMAL', 'PREMIUM') OR balloon_type IS NULL);

-- Tipos de producto
ALTER TABLE products DROP CONSTRAINT IF EXISTS chk_products_product_type;
ALTER TABLE products ADD CONSTRAINT chk_products_product_type
CHECK (product_type IN ('BALON_GAS', 'BIDON_AGUA', 'ACCESORIO', 'LIMPIEZA_HOGAR'));

-- ==================== USERS ====================
-- Estado de usuario
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check
CHECK (status IN ('active', 'inactive', 'deleted'));

-- ============================================
-- FIN DE CHECK CONSTRAINTS
-- ============================================
