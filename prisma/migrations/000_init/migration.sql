-- =============================================================================
-- MIGRACIÓN CONSOLIDADA - Alo Ganagas Sr. Próspero
-- Generada desde schema.prisma para despliegue en producción desde cero
-- Fecha: 2026-03-26
-- =============================================================================

-- =============================================
-- PASO 1: CREAR ENUMS
-- =============================================

-- CreateEnum
CREATE TYPE "enum_tipo_deuda" AS ENUM ('NOS_DEBEN', 'DEBEMOS');

-- CreateEnum
CREATE TYPE "enum_tipo_movimiento" AS ENUM ('ENTRADA', 'SALIDA', 'AJUSTE', 'TRANSFERENCIA');

-- CreateEnum
CREATE TYPE "enum_bonus_type" AS ENUM ('BONO_ARRANQUE', 'BONO_REFERIDO', 'BONO_10_REFERIDOS', 'BONO_MANTENIMIENTO', 'BONO_LEALTAD', 'USO_SALDO', 'AJUSTE_MANUAL');

-- CreateEnum
CREATE TYPE "enum_order_status" AS ENUM ('PENDIENTE', 'CONFIRMADO', 'ASIGNADO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO', 'DELETED');

-- CreateEnum
CREATE TYPE "enum_payment_method" AS ENUM ('EFECTIVO', 'YAPE', 'PLIN', 'TRANSFERENCIA', 'CREDITO', 'VALE_FISE', 'MIXTO', 'FISE', 'PENDIENTE');

-- CreateEnum
CREATE TYPE "enum_notification_type" AS ENUM ('PEDIDO', 'GANAGAS', 'ALERTA', 'SISTEMA', 'MANTENIMIENTO', 'CUMPLEANOS', 'REFERIDO');

-- CreateEnum
CREATE TYPE "enum_exchange_type" AS ENUM ('INTERCAMBIO_NORMAL', 'PRESTAMO_BALON', 'DEVOLUCION_EXTRA', 'SIN_INTERCAMBIO', 'VENTA_CON_ENVASE');

-- CreateEnum
CREATE TYPE "enum_credit_transaction_type" AS ENUM ('CARGO', 'ABONO');

-- CreateEnum
CREATE TYPE "enum_credit_origin" AS ENUM ('VENTA_CREDITO', 'PAGO_PARCIAL', 'PAGO_TOTAL', 'AJUSTE_MANUAL', 'PAGO_MIXTO');

-- =============================================
-- PASO 2: CREAR TABLAS (sin FKs)
-- =============================================

-- CreateTable
CREATE TABLE "permissions" (
    "id" SERIAL NOT NULL,
    "module" VARCHAR(100) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "description" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles_permissions" (
    "id" SERIAL NOT NULL,
    "role_id" INTEGER NOT NULL,
    "permission_id" INTEGER NOT NULL,
    "can_create" BOOLEAN NOT NULL DEFAULT false,
    "can_read" BOOLEAN NOT NULL DEFAULT false,
    "can_update" BOOLEAN NOT NULL DEFAULT false,
    "can_delete" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "roles_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "full_name" VARCHAR(100) NOT NULL,
    "email" VARCHAR(100) NOT NULL,
    "phone" VARCHAR(15),
    "password" VARCHAR(255) NOT NULL,
    "role_id" INTEGER NOT NULL,
    "birth_date" DATE,
    "last_login" TIMESTAMPTZ(6),
    "failed_login_attempts" INTEGER DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "password_reset_token" VARCHAR(255),
    "password_reset_expires" TIMESTAMPTZ(6),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "area" VARCHAR(100),
    "expected_checkout_time" TIME(6),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brands" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "product_type" VARCHAR(20) NOT NULL DEFAULT 'BALON_GAS',

    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "configurations" (
    "id" SERIAL NOT NULL,
    "key" VARCHAR(50) NOT NULL,
    "value" VARCHAR(255) NOT NULL,
    "description" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "configurations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" SERIAL NOT NULL,
    "ruc" VARCHAR(11),
    "business_name" VARCHAR(200) NOT NULL,
    "trade_name" VARCHAR(100),
    "address" VARCHAR(255),
    "phone" VARCHAR(15),
    "email" VARCHAR(100),
    "contact_person" VARCHAR(100),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouses" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "address" VARCHAR(255),
    "is_main" BOOLEAN DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "measurement_units" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "abbreviation" VARCHAR(10) NOT NULL,
    "description" VARCHAR(255),
    "is_active" BOOLEAN DEFAULT true,
    "created_at" TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP,
    "allows_decimals" BOOLEAN DEFAULT false,

    CONSTRAINT "measurement_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255),
    "is_active" BOOLEAN DEFAULT true,
    "display_order" INTEGER DEFAULT 0,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_method_configs" (
    "id" SERIAL NOT NULL,
    "method_type" VARCHAR(30) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "payment_method_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(255),
    "product_type" VARCHAR(20) NOT NULL,
    "balloon_type" VARCHAR(20),
    "brand_id" INTEGER NOT NULL,
    "warehouse_id" INTEGER,
    "capacity" DECIMAL(10,2),
    "sale_price" DECIMAL(10,2) NOT NULL,
    "cost" DECIMAL(10,2) DEFAULT 0,
    "available_stock" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "minimum_stock" DECIMAL(10,2) DEFAULT 5,
    "is_exchangeable" BOOLEAN DEFAULT false,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "puntos_cliente" DECIMAL(10,2) DEFAULT 0,
    "image_path" VARCHAR(500),
    "unit_id" INTEGER,
    "container_price" DECIMAL(10,2),

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendances" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "attendance_date" DATE NOT NULL,
    "check_in_time" TIME(6),
    "check_out_time" TIME(6),
    "attendance_type" VARCHAR(20) NOT NULL,
    "notes" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "is_closed" BOOLEAN NOT NULL DEFAULT false,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" INTEGER,

    CONSTRAINT "attendances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "dni" VARCHAR(15),
    "customer_type" VARCHAR(20) NOT NULL DEFAULT 'PERSONA_NATURAL',
    "address" VARCHAR(255) NOT NULL,
    "district" VARCHAR(100),
    "reference" VARCHAR(255),
    "latitude" DECIMAL(10,8),
    "longitude" DECIMAL(11,8),
    "ganagas_balance" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "loyalty_level" VARCHAR(20) NOT NULL DEFAULT 'BRONCE',
    "credit_limit" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "pending_debt" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "referrer_id" INTEGER,
    "first_purchase_date" TIMESTAMPTZ(6),
    "active_referrals_count" INTEGER NOT NULL DEFAULT 0,
    "ten_referrals_bonus_claimed" BOOLEAN NOT NULL DEFAULT false,
    "maintenance_purchase_count" INTEGER NOT NULL DEFAULT 0,
    "can_request_maintenance" BOOLEAN NOT NULL DEFAULT false,
    "last_maintenance_date" TIMESTAMPTZ(6),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "referral_code" VARCHAR(20) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "special_prices" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "special_points" DECIMAL(10,2),

    CONSTRAINT "special_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "startup_bonus_scales" (
    "id" SERIAL NOT NULL,
    "brand_id" INTEGER,
    "min_price" DECIMAL(10,2) NOT NULL,
    "max_price" DECIMAL(10,2) NOT NULL,
    "bonus_amount" DECIMAL(10,2) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "startup_bonus_scales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_warehouse_stock" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "warehouse_id" INTEGER NOT NULL,
    "available_stock" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "minimum_stock" DECIMAL(10,2) NOT NULL DEFAULT 5,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_warehouse_stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "empty_container_stock" (
    "id" SERIAL NOT NULL,
    "container_type" VARCHAR(20) NOT NULL,
    "warehouse_id" INTEGER NOT NULL,
    "empty_stock" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "empty_container_stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_registers" (
    "id" SERIAL NOT NULL,
    "register_number" VARCHAR(20) NOT NULL,
    "user_id" INTEGER NOT NULL,
    "open_date" DATE NOT NULL,
    "open_time" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "close_time" TIMESTAMPTZ(6),
    "register_status" VARCHAR(20) DEFAULT 'ABIERTA',
    "total_expected" DECIMAL(10,2) DEFAULT 0,
    "total_actual" DECIMAL(10,2) DEFAULT 0,
    "total_difference" DECIMAL(10,2) DEFAULT 0,
    "total_sales" DECIMAL(10,2) DEFAULT 0,
    "total_expenses" DECIMAL(10,2) DEFAULT 0,
    "orders_count" INTEGER DEFAULT 0,
    "closing_notes" TEXT,
    "approved_by" INTEGER,
    "approved_at" TIMESTAMPTZ(6),
    "approval_notes" TEXT,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "cash_registers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_register_balances" (
    "id" SERIAL NOT NULL,
    "cash_register_id" INTEGER NOT NULL,
    "payment_method" VARCHAR(30) NOT NULL,
    "opening_amount" DECIMAL(10,2) DEFAULT 0,
    "sales_amount" DECIMAL(10,2) DEFAULT 0,
    "expenses_amount" DECIMAL(10,2) DEFAULT 0,
    "expected_amount" DECIMAL(10,2) DEFAULT 0,
    "actual_amount" DECIMAL(10,2),
    "difference" DECIMAL(10,2) DEFAULT 0,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "cash_register_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_register_expenses" (
    "id" SERIAL NOT NULL,
    "cash_register_id" INTEGER NOT NULL,
    "category_id" INTEGER NOT NULL,
    "payment_method" VARCHAR(30) NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "description" VARCHAR(255),
    "voucher_path" VARCHAR(500),
    "expense_date" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "cash_register_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_register_observations" (
    "id" SERIAL NOT NULL,
    "cash_register_id" INTEGER NOT NULL,
    "observation_type" VARCHAR(20) NOT NULL,
    "message" TEXT NOT NULL,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "status" VARCHAR(20) DEFAULT 'active',

    CONSTRAINT "cash_register_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" SERIAL NOT NULL,
    "order_number" VARCHAR(20) NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "deliverer_id" INTEGER,
    "order_status" "enum_order_status" DEFAULT 'PENDIENTE',
    "delivery_address" VARCHAR(255) NOT NULL,
    "delivery_reference" VARCHAR(255),
    "latitude" DECIMAL(10,8),
    "longitude" DECIMAL(11,8),
    "subtotal" DECIMAL(10,2) NOT NULL,
    "discount" DECIMAL(10,2) DEFAULT 0,
    "ganagas_balance_used" DECIMAL(10,2) DEFAULT 0,
    "total" DECIMAL(10,2) NOT NULL,
    "payment_method" "enum_payment_method" NOT NULL,
    "amount_paid" DECIMAL(10,2) DEFAULT 0,
    "change_amount" DECIMAL(10,2) DEFAULT 0,
    "is_credit" BOOLEAN DEFAULT false,
    "order_datetime" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "confirmation_datetime" TIMESTAMPTZ(6),
    "assignment_datetime" TIMESTAMPTZ(6),
    "in_transit_datetime" TIMESTAMPTZ(6),
    "delivery_datetime" TIMESTAMPTZ(6),
    "notes" VARCHAR(500),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "arrived_at" TIMESTAMPTZ(6),
    "voucher_path" VARCHAR(500),
    "delivery_voucher_path" VARCHAR(500),
    "actual_payment_method" VARCHAR(50),
    "mixed_payment_details" JSONB,
    "arrival_notified" BOOLEAN DEFAULT false,
    "payment_preregistered_by" INTEGER,
    "payment_preregistered_at" TIMESTAMPTZ(6),
    "payment_preregistered_details" JSONB,
    "exchange_preregistered_by" INTEGER,
    "exchange_preregistered_at" TIMESTAMPTZ(6),
    "exchange_preregistered_details" JSONB,
    "preregistration_notes" VARCHAR(500),
    "cash_register_id" INTEGER,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_details" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "product_id" INTEGER NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL,
    "unit_price" DECIMAL(10,2) NOT NULL,
    "subtotal" DECIMAL(10,2) NOT NULL,
    "is_exchange" BOOLEAN DEFAULT false,
    "empty_received" INTEGER DEFAULT 0,
    "notes" VARCHAR(255),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "exchange_notes" VARCHAR(500),
    "extra_returned" INTEGER DEFAULT 0,
    "warehouse_destination_id" INTEGER,
    "unit_cost" DECIMAL(10,2) DEFAULT 0,
    "profit" DECIMAL(10,2) DEFAULT 0,
    "includes_container" BOOLEAN DEFAULT false,
    "container_price" DECIMAL(10,2),
    "container_subtotal" DECIMAL(10,2) DEFAULT 0,
    "warehouse_id" INTEGER,

    CONSTRAINT "order_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_payments" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "payment_method" VARCHAR(20) NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "voucher_path" VARCHAR(500),
    "fise_voucher_number" VARCHAR(50),
    "fise_signature_path" VARCHAR(500),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "fise_dni" VARCHAR(15),

    CONSTRAINT "order_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER NOT NULL,
    "warehouse_id" INTEGER,
    "movement_type" "enum_tipo_movimiento" NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "quantity_full" INTEGER NOT NULL DEFAULT 0,
    "quantity_empty" INTEGER NOT NULL DEFAULT 0,
    "previous_stock" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "new_stock" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "supplier_id" INTEGER,
    "order_id" INTEGER,
    "reason" VARCHAR(255),
    "reference_document" VARCHAR(50),
    "status" INTEGER NOT NULL DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "destination_warehouse_id" INTEGER,
    "related_movement_id" INTEGER,

    CONSTRAINT "inventory_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_loans" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER,
    "customer_id" INTEGER NOT NULL,
    "quantity" INTEGER DEFAULT 0,
    "quantity_returned" INTEGER DEFAULT 0,
    "debt_type" "enum_tipo_deuda" NOT NULL,
    "loan_date" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "return_date" TIMESTAMPTZ(6),
    "order_id" INTEGER,
    "notes" VARCHAR(255),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "warehouse_id" INTEGER,
    "container_type" VARCHAR(20) NOT NULL,

    CONSTRAINT "customer_loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_loans" (
    "id" SERIAL NOT NULL,
    "product_id" INTEGER,
    "supplier_id" INTEGER NOT NULL,
    "quantity" INTEGER DEFAULT 0,
    "quantity_returned" INTEGER DEFAULT 0,
    "debt_type" "enum_tipo_deuda" NOT NULL,
    "loan_date" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "return_date" TIMESTAMPTZ(6),
    "notes" VARCHAR(255),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "container_type" VARCHAR(20) NOT NULL,

    CONSTRAINT "supplier_loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_loan_returns" (
    "id" SERIAL NOT NULL,
    "customer_loan_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "quantity_returned" INTEGER NOT NULL,
    "returned_by" INTEGER NOT NULL,
    "notes" TEXT,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "warehouse_id" INTEGER,

    CONSTRAINT "customer_loan_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_loan_returns" (
    "id" SERIAL NOT NULL,
    "supplier_loan_id" INTEGER NOT NULL,
    "supplier_id" INTEGER NOT NULL,
    "quantity_returned" INTEGER NOT NULL,
    "returned_by" INTEGER NOT NULL,
    "notes" TEXT,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "supplier_loan_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ganagas_movements" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "bonus_type" "enum_bonus_type" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "previous_balance" DECIMAL(10,2) NOT NULL,
    "new_balance" DECIMAL(10,2) NOT NULL,
    "order_id" INTEGER,
    "related_customer_id" INTEGER,
    "description" VARCHAR(255),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "ganagas_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cylinder_exchanges" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "order_detail_id" INTEGER,
    "product_id" INTEGER NOT NULL,
    "deliverer_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "exchange_type" "enum_exchange_type" NOT NULL DEFAULT 'INTERCAMBIO_NORMAL',
    "quantity_delivered" INTEGER NOT NULL DEFAULT 0,
    "quantity_expected" INTEGER NOT NULL DEFAULT 0,
    "quantity_received" INTEGER NOT NULL DEFAULT 0,
    "quantity_extra_returned" INTEGER NOT NULL DEFAULT 0,
    "loan_quantity" INTEGER DEFAULT 0,
    "notes" VARCHAR(500),
    "status" INTEGER DEFAULT 1,
    "user_id_register" INTEGER,
    "date_time_register" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),
    "customer_loan_id" INTEGER,
    "warehouse_id" INTEGER,

    CONSTRAINT "cylinder_exchanges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "notification_type" "enum_notification_type" NOT NULL DEFAULT 'SISTEMA',
    "is_read" BOOLEAN DEFAULT false,
    "reference_id" INTEGER,
    "reference_type" VARCHAR(50),
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_requests" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "request_number" VARCHAR(20) NOT NULL,
    "request_type" VARCHAR(50) NOT NULL,
    "description" TEXT,
    "priority" VARCHAR(20) DEFAULT 'NORMAL',
    "status" VARCHAR(20) DEFAULT 'PENDIENTE',
    "request_datetime" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "scheduled_datetime" TIMESTAMPTZ(6),
    "completed_datetime" TIMESTAMPTZ(6),
    "notes" TEXT,
    "cancellation_reason" TEXT,
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "maintenance_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_schedules" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER,
    "customer_id" INTEGER NOT NULL,
    "technician_id" INTEGER,
    "schedule_number" VARCHAR(20) NOT NULL,
    "scheduled_date" DATE NOT NULL,
    "scheduled_time_from" TIME(6),
    "scheduled_time_to" TIME(6),
    "status" VARCHAR(20) DEFAULT 'PROGRAMADA',
    "visit_address" VARCHAR(255) NOT NULL,
    "visit_reference" VARCHAR(255),
    "district" VARCHAR(100),
    "latitude" DECIMAL(10,8),
    "longitude" DECIMAL(11,8),
    "customer_confirmed" BOOLEAN DEFAULT false,
    "confirmation_datetime" TIMESTAMPTZ(6),
    "confirmation_method" VARCHAR(50),
    "notes" TEXT,
    "cancellation_reason" TEXT,
    "reschedule_count" INTEGER DEFAULT 0,
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "maintenance_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_services" (
    "id" SERIAL NOT NULL,
    "schedule_id" INTEGER,
    "customer_id" INTEGER NOT NULL,
    "technician_id" INTEGER,
    "service_number" VARCHAR(20) NOT NULL,
    "service_type" VARCHAR(50) NOT NULL,
    "work_description" TEXT NOT NULL,
    "findings" TEXT,
    "actions_taken" TEXT,
    "recommendations" TEXT,
    "equipment_checked" JSONB DEFAULT '[]',
    "parts_replaced" JSONB DEFAULT '[]',
    "result" VARCHAR(20) NOT NULL,
    "follow_up_required" BOOLEAN DEFAULT false,
    "follow_up_notes" TEXT,
    "next_maintenance_date" DATE,
    "arrival_datetime" TIMESTAMPTZ(6),
    "departure_datetime" TIMESTAMPTZ(6),
    "completion_datetime" TIMESTAMPTZ(6),
    "duration_minutes" INTEGER,
    "customer_signature" TEXT,
    "photos" JSONB DEFAULT '[]',
    "labor_cost" DECIMAL(10,2) DEFAULT 0,
    "parts_cost" DECIMAL(10,2) DEFAULT 0,
    "total_cost" DECIMAL(10,2) DEFAULT 0,
    "is_warranty" BOOLEAN DEFAULT false,
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "maintenance_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "osinergmin_documents" (
    "id" SERIAL NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "file_path" VARCHAR(500) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "publication_date" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiration_date" TIMESTAMPTZ(6),
    "is_published" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER NOT NULL,
    "date_time_registration" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "osinergmin_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_accounts" (
    "id" SERIAL NOT NULL,
    "payment_method_config_id" INTEGER NOT NULL,
    "bank_name" VARCHAR(100) NOT NULL,
    "account_type" VARCHAR(30) NOT NULL,
    "account_number" VARCHAR(30) NOT NULL,
    "cci_number" VARCHAR(25),
    "holder_name" VARCHAR(100) NOT NULL,
    "holder_dni" VARCHAR(15),
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_wallet_configs" (
    "id" SERIAL NOT NULL,
    "payment_method_config_id" INTEGER NOT NULL,
    "phone_number" VARCHAR(15) NOT NULL,
    "holder_name" VARCHAR(100) NOT NULL,
    "qr_image_path" VARCHAR(500),
    "status" VARCHAR(20) NOT NULL DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "mobile_wallet_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_transactions" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "transaction_type" "enum_credit_transaction_type" NOT NULL,
    "origin" "enum_credit_origin" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "previous_debt" DECIMAL(10,2) NOT NULL,
    "new_debt" DECIMAL(10,2) NOT NULL,
    "order_id" INTEGER,
    "description" VARCHAR(500),
    "voucher_path" VARCHAR(500),
    "collected_by" INTEGER,
    "collection_date" TIMESTAMPTZ(6),
    "payment_method" VARCHAR(30),
    "status" VARCHAR(20) DEFAULT 'active',
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "user_id_modification" INTEGER,
    "date_time_modification" TIMESTAMPTZ(6),

    CONSTRAINT "customer_credit_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_collection_assignments" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "assigned_to" INTEGER NOT NULL,
    "assigned_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6),
    "status" VARCHAR(20) DEFAULT 'PENDIENTE',
    "collected_amount" DECIMAL(10,2),
    "collection_transaction_id" INTEGER,
    "notes" VARCHAR(500),
    "user_id_registration" INTEGER,
    "date_time_registration" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_collection_assignments_pkey" PRIMARY KEY ("id")
);

-- =============================================
-- PASO 3: CREAR UNIQUE CONSTRAINTS
-- =============================================

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_role_permission" ON "roles_permissions"("role_id", "permission_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "brands_name_key" ON "brands"("name");

-- CreateIndex
CREATE UNIQUE INDEX "configurations_key_key" ON "configurations"("key");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_ruc_key" ON "suppliers"("ruc");

-- CreateIndex
CREATE UNIQUE INDEX "measurement_units_code_key" ON "measurement_units"("code");

-- CreateIndex
CREATE UNIQUE INDEX "payment_method_configs_method_type_key" ON "payment_method_configs"("method_type");

-- CreateIndex
CREATE UNIQUE INDEX "products_code_key" ON "products"("code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_attendances_user_date" ON "attendances"("user_id", "attendance_date");

-- CreateIndex
CREATE UNIQUE INDEX "uq_customers_user_id" ON "customers"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_referral_code_key" ON "customers"("referral_code");

-- CreateIndex
CREATE UNIQUE INDEX "uq_special_prices_customer_product" ON "special_prices"("customer_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "uq_product_warehouse" ON "product_warehouse_stock"("product_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "empty_container_stock_container_type_warehouse_id_key" ON "empty_container_stock"("container_type", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_registers_register_number_key" ON "cash_registers"("register_number");

-- CreateIndex
CREATE UNIQUE INDEX "cash_register_balances_cash_register_id_payment_method_key" ON "cash_register_balances"("cash_register_id", "payment_method");

-- CreateIndex
CREATE UNIQUE INDEX "orders_order_number_key" ON "orders"("order_number");

-- CreateIndex
CREATE UNIQUE INDEX "uq_mobile_wallet_payment_method" ON "mobile_wallet_configs"("payment_method_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_requests_request_number_key" ON "maintenance_requests"("request_number");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_schedules_schedule_number_key" ON "maintenance_schedules"("schedule_number");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_services_service_number_key" ON "maintenance_services"("service_number");

-- =============================================
-- PASO 4: CREAR ÍNDICES
-- =============================================

-- permissions
CREATE INDEX "idx_permissions_code" ON "permissions"("code");
CREATE INDEX "idx_permissions_module" ON "permissions"("module");
CREATE INDEX "idx_permissions_status" ON "permissions"("status");

-- roles
CREATE INDEX "idx_roles_code" ON "roles"("code");
CREATE INDEX "idx_roles_status" ON "roles"("status");

-- roles_permissions
CREATE INDEX "idx_roles_permissions_permission_id" ON "roles_permissions"("permission_id");
CREATE INDEX "idx_roles_permissions_role_id" ON "roles_permissions"("role_id");
CREATE INDEX "idx_roles_permissions_status" ON "roles_permissions"("status");

-- users
CREATE INDEX "idx_users_area" ON "users"("area");
CREATE INDEX "idx_users_email" ON "users"("email");
CREATE INDEX "idx_users_phone" ON "users"("phone");
CREATE INDEX "idx_users_role_id" ON "users"("role_id");
CREATE INDEX "idx_users_status" ON "users"("status");

-- brands
CREATE INDEX "idx_brands_name" ON "brands"("name");
CREATE INDEX "idx_brands_product_type" ON "brands"("product_type");
CREATE INDEX "idx_brands_status" ON "brands"("status");

-- configurations
CREATE INDEX "idx_configurations_key" ON "configurations"("key");
CREATE INDEX "idx_configurations_status" ON "configurations"("status");

-- suppliers
CREATE INDEX "idx_suppliers_business_name" ON "suppliers"("business_name");
CREATE INDEX "idx_suppliers_ruc" ON "suppliers"("ruc");
CREATE INDEX "idx_suppliers_status" ON "suppliers"("status");

-- warehouses
CREATE INDEX "idx_warehouses_is_main" ON "warehouses"("is_main");
CREATE INDEX "idx_warehouses_name" ON "warehouses"("name");
CREATE INDEX "idx_warehouses_status" ON "warehouses"("status");

-- measurement_units
CREATE INDEX "idx_measurement_units_code" ON "measurement_units"("code");
CREATE INDEX "idx_measurement_units_is_active" ON "measurement_units"("is_active");

-- payment_method_configs
CREATE INDEX "idx_payment_method_configs_display_order" ON "payment_method_configs"("display_order");
CREATE INDEX "idx_payment_method_configs_is_active" ON "payment_method_configs"("is_active");
CREATE INDEX "idx_payment_method_configs_method_type" ON "payment_method_configs"("method_type");
CREATE INDEX "idx_payment_method_configs_status" ON "payment_method_configs"("status");

-- products
CREATE INDEX "idx_products_balloon_type" ON "products"("balloon_type");
CREATE INDEX "idx_products_brand_id" ON "products"("brand_id");
CREATE INDEX "idx_products_code" ON "products"("code");
CREATE INDEX "idx_products_product_type" ON "products"("product_type");
CREATE INDEX "idx_products_puntos_cliente" ON "products"("puntos_cliente");
CREATE INDEX "idx_products_status" ON "products"("status");
CREATE INDEX "idx_products_unit_id" ON "products"("unit_id");
CREATE INDEX "idx_products_warehouse_id" ON "products"("warehouse_id");

-- attendances
CREATE INDEX "idx_attendances_date" ON "attendances"("attendance_date");
CREATE INDEX "idx_attendances_is_closed" ON "attendances"("is_closed");
CREATE INDEX "idx_attendances_type" ON "attendances"("attendance_type");
CREATE INDEX "idx_attendances_user_date_closed" ON "attendances"("user_id", "attendance_date", "is_closed");
CREATE INDEX "idx_attendances_user_id" ON "attendances"("user_id");

-- customers
CREATE INDEX "idx_customers_customer_type" ON "customers"("customer_type");
CREATE INDEX "idx_customers_dni" ON "customers"("dni");
CREATE INDEX "idx_customers_loyalty_level" ON "customers"("loyalty_level");
CREATE INDEX "idx_customers_referral_code" ON "customers"("referral_code");
CREATE INDEX "idx_customers_referrer_id" ON "customers"("referrer_id");
CREATE INDEX "idx_customers_status" ON "customers"("status");
CREATE INDEX "idx_customers_user_id" ON "customers"("user_id");

-- special_prices
CREATE INDEX "idx_special_prices_customer_id" ON "special_prices"("customer_id");
CREATE INDEX "idx_special_prices_product_id" ON "special_prices"("product_id");
CREATE INDEX "idx_special_prices_status" ON "special_prices"("status");

-- startup_bonus_scales
CREATE INDEX "idx_startup_bonus_scales_brand_id" ON "startup_bonus_scales"("brand_id");
CREATE INDEX "idx_startup_bonus_scales_price_range" ON "startup_bonus_scales"("min_price", "max_price");
CREATE INDEX "idx_startup_bonus_scales_status" ON "startup_bonus_scales"("status");

-- product_warehouse_stock
CREATE INDEX "idx_pws_available_stock" ON "product_warehouse_stock"("available_stock");
CREATE INDEX "idx_pws_product_id" ON "product_warehouse_stock"("product_id");
CREATE INDEX "idx_pws_warehouse_id" ON "product_warehouse_stock"("warehouse_id");

-- empty_container_stock
CREATE INDEX "idx_ecs_type_warehouse" ON "empty_container_stock"("container_type", "warehouse_id");

-- cash_registers
CREATE INDEX "idx_cash_registers_open_date" ON "cash_registers"("open_date");
CREATE INDEX "idx_cash_registers_status" ON "cash_registers"("register_status");
CREATE INDEX "idx_cash_registers_user_id" ON "cash_registers"("user_id");

-- cash_register_balances
CREATE INDEX "idx_cash_register_balances_cash_id" ON "cash_register_balances"("cash_register_id");

-- cash_register_expenses
CREATE INDEX "idx_cash_register_expenses_cash_id" ON "cash_register_expenses"("cash_register_id");

-- orders
CREATE INDEX "idx_orders_arrived_at" ON "orders"("arrived_at");
CREATE INDEX "idx_orders_cash_register_id" ON "orders"("cash_register_id");
CREATE INDEX "idx_orders_customer_id" ON "orders"("customer_id");
CREATE INDEX "idx_orders_deliverer_id" ON "orders"("deliverer_id");
CREATE INDEX "idx_orders_exchange_preregistered_by" ON "orders"("exchange_preregistered_by");
CREATE INDEX "idx_orders_is_credit" ON "orders"("is_credit");
CREATE INDEX "idx_orders_order_datetime" ON "orders"("order_datetime");
CREATE INDEX "idx_orders_order_number" ON "orders"("order_number");
CREATE INDEX "idx_orders_order_status" ON "orders"("order_status");
CREATE INDEX "idx_orders_payment_method" ON "orders"("payment_method");
CREATE INDEX "idx_orders_payment_preregistered_at" ON "orders"("payment_preregistered_at");
CREATE INDEX "idx_orders_payment_preregistered_by" ON "orders"("payment_preregistered_by");
CREATE INDEX "idx_orders_status" ON "orders"("status");

-- order_details
CREATE INDEX "idx_order_details_includes_container" ON "order_details"("includes_container");
CREATE INDEX "idx_order_details_order_id" ON "order_details"("order_id");
CREATE INDEX "idx_order_details_product_id" ON "order_details"("product_id");
CREATE INDEX "idx_order_details_product_profit" ON "order_details"("product_id", "profit");
CREATE INDEX "idx_order_details_profit" ON "order_details"("profit");
CREATE INDEX "idx_order_details_status" ON "order_details"("status");
CREATE INDEX "idx_order_details_warehouse_destination" ON "order_details"("warehouse_destination_id");
CREATE INDEX "idx_order_details_warehouse_id" ON "order_details"("warehouse_id");

-- order_payments
CREATE INDEX "idx_order_payments_order_id" ON "order_payments"("order_id");
CREATE INDEX "idx_order_payments_payment_method" ON "order_payments"("payment_method");
CREATE INDEX "idx_order_payments_registration" ON "order_payments"("date_time_registration");
CREATE INDEX "idx_order_payments_status" ON "order_payments"("status");

-- inventory_movements
CREATE INDEX "idx_inventory_movements_destination_warehouse" ON "inventory_movements"("destination_warehouse_id");
CREATE INDEX "idx_inventory_movements_related_movement" ON "inventory_movements"("related_movement_id");

-- customer_loans
CREATE INDEX "idx_cl_container_type" ON "customer_loans"("container_type");
CREATE INDEX "idx_customer_loans_customer_id" ON "customer_loans"("customer_id");
CREATE INDEX "idx_customer_loans_debt_type" ON "customer_loans"("debt_type");
CREATE INDEX "idx_customer_loans_loan_date" ON "customer_loans"("loan_date");
CREATE INDEX "idx_customer_loans_product_id" ON "customer_loans"("product_id");
CREATE INDEX "idx_customer_loans_status" ON "customer_loans"("status");
CREATE INDEX "idx_customer_loans_warehouse_id" ON "customer_loans"("warehouse_id");

-- supplier_loans
CREATE INDEX "idx_sl_container_type" ON "supplier_loans"("container_type");
CREATE INDEX "idx_supplier_loans_debt_type" ON "supplier_loans"("debt_type");
CREATE INDEX "idx_supplier_loans_loan_date" ON "supplier_loans"("loan_date");
CREATE INDEX "idx_supplier_loans_product_id" ON "supplier_loans"("product_id");
CREATE INDEX "idx_supplier_loans_status" ON "supplier_loans"("status");
CREATE INDEX "idx_supplier_loans_supplier_id" ON "supplier_loans"("supplier_id");

-- customer_loan_returns
CREATE INDEX "idx_customer_loan_returns_customer_id" ON "customer_loan_returns"("customer_id");
CREATE INDEX "idx_customer_loan_returns_loan_id" ON "customer_loan_returns"("customer_loan_id");
CREATE INDEX "idx_customer_loan_returns_registration" ON "customer_loan_returns"("date_time_registration");
CREATE INDEX "idx_customer_loan_returns_status" ON "customer_loan_returns"("status");
CREATE INDEX "idx_customer_loan_returns_warehouse_id" ON "customer_loan_returns"("warehouse_id");

-- supplier_loan_returns
CREATE INDEX "idx_supplier_loan_returns_loan_id" ON "supplier_loan_returns"("supplier_loan_id");
CREATE INDEX "idx_supplier_loan_returns_registration" ON "supplier_loan_returns"("date_time_registration");
CREATE INDEX "idx_supplier_loan_returns_status" ON "supplier_loan_returns"("status");
CREATE INDEX "idx_supplier_loan_returns_supplier_id" ON "supplier_loan_returns"("supplier_id");

-- ganagas_movements
CREATE INDEX "idx_ganagas_movements_bonus_type" ON "ganagas_movements"("bonus_type");
CREATE INDEX "idx_ganagas_movements_customer_id" ON "ganagas_movements"("customer_id");
CREATE INDEX "idx_ganagas_movements_order_id" ON "ganagas_movements"("order_id");
CREATE INDEX "idx_ganagas_movements_status" ON "ganagas_movements"("status");

-- cylinder_exchanges
CREATE INDEX "idx_cylinder_exchanges_customer_id" ON "cylinder_exchanges"("customer_id");
CREATE INDEX "idx_cylinder_exchanges_customer_loan_id" ON "cylinder_exchanges"("customer_loan_id");
CREATE INDEX "idx_cylinder_exchanges_date" ON "cylinder_exchanges"("date_time_register" DESC);
CREATE INDEX "idx_cylinder_exchanges_deliverer_date" ON "cylinder_exchanges"("deliverer_id", "date_time_register" DESC);
CREATE INDEX "idx_cylinder_exchanges_deliverer_id" ON "cylinder_exchanges"("deliverer_id");
CREATE INDEX "idx_cylinder_exchanges_exchange_type" ON "cylinder_exchanges"("exchange_type");
CREATE INDEX "idx_cylinder_exchanges_order_detail_id" ON "cylinder_exchanges"("order_detail_id");
CREATE INDEX "idx_cylinder_exchanges_order_id" ON "cylinder_exchanges"("order_id");
CREATE INDEX "idx_cylinder_exchanges_product_id" ON "cylinder_exchanges"("product_id");
CREATE INDEX "idx_cylinder_exchanges_status" ON "cylinder_exchanges"("status");
CREATE INDEX "idx_cylinder_exchanges_warehouse_id" ON "cylinder_exchanges"("warehouse_id");

-- notifications
CREATE INDEX "idx_notifications_date" ON "notifications"("date_time_registration" DESC);
CREATE INDEX "idx_notifications_is_read" ON "notifications"("is_read");
CREATE INDEX "idx_notifications_status" ON "notifications"("status");
CREATE INDEX "idx_notifications_type" ON "notifications"("notification_type");
CREATE INDEX "idx_notifications_user_id" ON "notifications"("user_id");

-- maintenance_requests
CREATE INDEX "idx_maintenance_requests_customer" ON "maintenance_requests"("customer_id");
CREATE INDEX "idx_maintenance_requests_datetime" ON "maintenance_requests"("request_datetime" DESC);
CREATE INDEX "idx_maintenance_requests_number" ON "maintenance_requests"("request_number");
CREATE INDEX "idx_maintenance_requests_priority" ON "maintenance_requests"("priority");
CREATE INDEX "idx_maintenance_requests_status" ON "maintenance_requests"("status");

-- maintenance_schedules
CREATE INDEX "idx_maintenance_schedules_customer" ON "maintenance_schedules"("customer_id");
CREATE INDEX "idx_maintenance_schedules_date" ON "maintenance_schedules"("scheduled_date");
CREATE INDEX "idx_maintenance_schedules_number" ON "maintenance_schedules"("schedule_number");
CREATE INDEX "idx_maintenance_schedules_request" ON "maintenance_schedules"("request_id");
CREATE INDEX "idx_maintenance_schedules_status" ON "maintenance_schedules"("status");
CREATE INDEX "idx_maintenance_schedules_technician" ON "maintenance_schedules"("technician_id");

-- maintenance_services
CREATE INDEX "idx_maintenance_services_customer" ON "maintenance_services"("customer_id");
CREATE INDEX "idx_maintenance_services_datetime" ON "maintenance_services"("completion_datetime" DESC);
CREATE INDEX "idx_maintenance_services_number" ON "maintenance_services"("service_number");
CREATE INDEX "idx_maintenance_services_result" ON "maintenance_services"("result");
CREATE INDEX "idx_maintenance_services_schedule" ON "maintenance_services"("schedule_id");
CREATE INDEX "idx_maintenance_services_status" ON "maintenance_services"("status");
CREATE INDEX "idx_maintenance_services_technician" ON "maintenance_services"("technician_id");
CREATE INDEX "idx_maintenance_services_type" ON "maintenance_services"("service_type");

-- osinergmin_documents
CREATE INDEX "idx_osinergmin_publication_date" ON "osinergmin_documents"("publication_date" DESC);
CREATE INDEX "idx_osinergmin_title" ON "osinergmin_documents"("title");

-- bank_accounts
CREATE INDEX "idx_bank_accounts_bank_name" ON "bank_accounts"("bank_name");
CREATE INDEX "idx_bank_accounts_display_order" ON "bank_accounts"("display_order");
CREATE INDEX "idx_bank_accounts_payment_method_id" ON "bank_accounts"("payment_method_config_id");
CREATE INDEX "idx_bank_accounts_status" ON "bank_accounts"("status");

-- mobile_wallet_configs
CREATE INDEX "idx_mobile_wallet_configs_payment_method_id" ON "mobile_wallet_configs"("payment_method_config_id");
CREATE INDEX "idx_mobile_wallet_configs_status" ON "mobile_wallet_configs"("status");

-- customer_credit_transactions
CREATE INDEX "idx_cct_collected_by" ON "customer_credit_transactions"("collected_by");
CREATE INDEX "idx_cct_collection_date" ON "customer_credit_transactions"("collection_date");
CREATE INDEX "idx_cct_customer_id" ON "customer_credit_transactions"("customer_id");
CREATE INDEX "idx_cct_customer_status_date" ON "customer_credit_transactions"("customer_id", "status", "date_time_registration" DESC);
CREATE INDEX "idx_cct_date_registration" ON "customer_credit_transactions"("date_time_registration" DESC);
CREATE INDEX "idx_cct_order_id" ON "customer_credit_transactions"("order_id");
CREATE INDEX "idx_cct_origin" ON "customer_credit_transactions"("origin");
CREATE INDEX "idx_cct_payment_method" ON "customer_credit_transactions"("payment_method");
CREATE INDEX "idx_cct_status" ON "customer_credit_transactions"("status");
CREATE INDEX "idx_cct_transaction_type" ON "customer_credit_transactions"("transaction_type");

-- credit_collection_assignments
CREATE INDEX "idx_cca_assigned_at" ON "credit_collection_assignments"("assigned_at" DESC);
CREATE INDEX "idx_cca_assigned_status" ON "credit_collection_assignments"("assigned_to", "status");
CREATE INDEX "idx_cca_assigned_to" ON "credit_collection_assignments"("assigned_to");
CREATE INDEX "idx_cca_customer_id" ON "credit_collection_assignments"("customer_id");
CREATE INDEX "idx_cca_expires_at" ON "credit_collection_assignments"("expires_at");
CREATE INDEX "idx_cca_status" ON "credit_collection_assignments"("status");

-- =============================================
-- PASO 5: CREAR FOREIGN KEYS
-- =============================================

-- roles_permissions
ALTER TABLE "roles_permissions" ADD CONSTRAINT "fk_roles_permissions_permission" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "roles_permissions" ADD CONSTRAINT "fk_roles_permissions_role" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- users
ALTER TABLE "users" ADD CONSTRAINT "fk_users_role" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- products
ALTER TABLE "products" ADD CONSTRAINT "fk_products_brand" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "products" ADD CONSTRAINT "fk_products_measurement_unit" FOREIGN KEY ("unit_id") REFERENCES "measurement_units"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "products" ADD CONSTRAINT "fk_products_warehouse" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- attendances
ALTER TABLE "attendances" ADD CONSTRAINT "fk_attendances_closed_by_users" FOREIGN KEY ("closed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "attendances" ADD CONSTRAINT "fk_attendances_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- customers
ALTER TABLE "customers" ADD CONSTRAINT "fk_customers_referrer" FOREIGN KEY ("referrer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customers" ADD CONSTRAINT "fk_customers_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- special_prices
ALTER TABLE "special_prices" ADD CONSTRAINT "fk_special_prices_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "special_prices" ADD CONSTRAINT "fk_special_prices_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- startup_bonus_scales
ALTER TABLE "startup_bonus_scales" ADD CONSTRAINT "fk_startup_bonus_scales_brand" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- product_warehouse_stock
ALTER TABLE "product_warehouse_stock" ADD CONSTRAINT "fk_pws_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "product_warehouse_stock" ADD CONSTRAINT "fk_pws_warehouse" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- empty_container_stock
ALTER TABLE "empty_container_stock" ADD CONSTRAINT "empty_container_stock_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- cash_registers
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_registers" ADD CONSTRAINT "cash_registers_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- cash_register_balances
ALTER TABLE "cash_register_balances" ADD CONSTRAINT "cash_register_balances_cash_register_id_fkey" FOREIGN KEY ("cash_register_id") REFERENCES "cash_registers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "cash_register_balances" ADD CONSTRAINT "cash_register_balances_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_register_balances" ADD CONSTRAINT "cash_register_balances_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- cash_register_expenses
ALTER TABLE "cash_register_expenses" ADD CONSTRAINT "cash_register_expenses_cash_register_id_fkey" FOREIGN KEY ("cash_register_id") REFERENCES "cash_registers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "cash_register_expenses" ADD CONSTRAINT "cash_register_expenses_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "expense_categories"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_register_expenses" ADD CONSTRAINT "cash_register_expenses_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cash_register_expenses" ADD CONSTRAINT "cash_register_expenses_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- cash_register_observations
ALTER TABLE "cash_register_observations" ADD CONSTRAINT "cash_register_observations_cash_register_id_fkey" FOREIGN KEY ("cash_register_id") REFERENCES "cash_registers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "cash_register_observations" ADD CONSTRAINT "cash_register_observations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- expense_categories
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- orders
ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_deliverer" FOREIGN KEY ("deliverer_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_exchange_preregistered_by" FOREIGN KEY ("exchange_preregistered_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "fk_orders_payment_preregistered_by" FOREIGN KEY ("payment_preregistered_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_register_id_fkey" FOREIGN KEY ("cash_register_id") REFERENCES "cash_registers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- order_details
ALTER TABLE "order_details" ADD CONSTRAINT "fk_order_details_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "order_details" ADD CONSTRAINT "fk_order_details_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "order_details" ADD CONSTRAINT "fk_order_details_warehouse_destination" FOREIGN KEY ("warehouse_destination_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_details" ADD CONSTRAINT "fk_order_details_warehouse_source" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- order_payments
ALTER TABLE "order_payments" ADD CONSTRAINT "fk_order_payments_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_payments" ADD CONSTRAINT "fk_order_payments_user_mod" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_payments" ADD CONSTRAINT "fk_order_payments_user_reg" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- inventory_movements
ALTER TABLE "inventory_movements" ADD CONSTRAINT "fk_inventory_movements_destination_warehouse" FOREIGN KEY ("destination_warehouse_id") REFERENCES "warehouses"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "fk_inventory_movements_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "fk_inventory_movements_related_movement" FOREIGN KEY ("related_movement_id") REFERENCES "inventory_movements"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- customer_loans
ALTER TABLE "customer_loans" ADD CONSTRAINT "fk_customer_loans_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "customer_loans" ADD CONSTRAINT "fk_customer_loans_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "customer_loans" ADD CONSTRAINT "fk_customer_loans_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "customer_loans" ADD CONSTRAINT "fk_customer_loans_warehouse" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- supplier_loans
ALTER TABLE "supplier_loans" ADD CONSTRAINT "fk_supplier_loans_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "supplier_loans" ADD CONSTRAINT "fk_supplier_loans_supplier" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- customer_loan_returns
ALTER TABLE "customer_loan_returns" ADD CONSTRAINT "fk_customer_loan_returns_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "customer_loan_returns" ADD CONSTRAINT "fk_customer_loan_returns_loan" FOREIGN KEY ("customer_loan_id") REFERENCES "customer_loans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "customer_loan_returns" ADD CONSTRAINT "fk_customer_loan_returns_warehouse" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- supplier_loan_returns
ALTER TABLE "supplier_loan_returns" ADD CONSTRAINT "fk_supplier_loan_returns_loan" FOREIGN KEY ("supplier_loan_id") REFERENCES "supplier_loans"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "supplier_loan_returns" ADD CONSTRAINT "fk_supplier_loan_returns_supplier" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ganagas_movements
ALTER TABLE "ganagas_movements" ADD CONSTRAINT "fk_ganagas_movements_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ganagas_movements" ADD CONSTRAINT "fk_ganagas_movements_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "ganagas_movements" ADD CONSTRAINT "fk_ganagas_movements_related" FOREIGN KEY ("related_customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- cylinder_exchanges
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_deliverer" FOREIGN KEY ("deliverer_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_order_detail" FOREIGN KEY ("order_detail_id") REFERENCES "order_details"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cylinder_exchanges" ADD CONSTRAINT "fk_cylinder_exchanges_warehouse" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- notifications
ALTER TABLE "notifications" ADD CONSTRAINT "fk_notifications_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- maintenance_requests
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- maintenance_schedules
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "maintenance_requests"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_schedules" ADD CONSTRAINT "maintenance_schedules_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- maintenance_services
ALTER TABLE "maintenance_services" ADD CONSTRAINT "maintenance_services_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_services" ADD CONSTRAINT "maintenance_services_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "maintenance_schedules"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_services" ADD CONSTRAINT "maintenance_services_technician_id_fkey" FOREIGN KEY ("technician_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_services" ADD CONSTRAINT "maintenance_services_user_id_modification_fkey" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "maintenance_services" ADD CONSTRAINT "maintenance_services_user_id_registration_fkey" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- osinergmin_documents
ALTER TABLE "osinergmin_documents" ADD CONSTRAINT "fk_osinergmin_user_modification" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "osinergmin_documents" ADD CONSTRAINT "fk_osinergmin_user_registration" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- bank_accounts
ALTER TABLE "bank_accounts" ADD CONSTRAINT "fk_bank_accounts_payment_method" FOREIGN KEY ("payment_method_config_id") REFERENCES "payment_method_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bank_accounts" ADD CONSTRAINT "fk_bank_accounts_user_mod" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bank_accounts" ADD CONSTRAINT "fk_bank_accounts_user_reg" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- mobile_wallet_configs
ALTER TABLE "mobile_wallet_configs" ADD CONSTRAINT "fk_mobile_wallet_configs_payment_method" FOREIGN KEY ("payment_method_config_id") REFERENCES "payment_method_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mobile_wallet_configs" ADD CONSTRAINT "fk_mobile_wallet_configs_user_mod" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "mobile_wallet_configs" ADD CONSTRAINT "fk_mobile_wallet_configs_user_reg" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- payment_method_configs
ALTER TABLE "payment_method_configs" ADD CONSTRAINT "fk_payment_method_configs_user_mod" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "payment_method_configs" ADD CONSTRAINT "fk_payment_method_configs_user_reg" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- customer_credit_transactions
ALTER TABLE "customer_credit_transactions" ADD CONSTRAINT "fk_cct_collected_by" FOREIGN KEY ("collected_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "customer_credit_transactions" ADD CONSTRAINT "fk_cct_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "customer_credit_transactions" ADD CONSTRAINT "fk_cct_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "customer_credit_transactions" ADD CONSTRAINT "fk_cct_user_modification" FOREIGN KEY ("user_id_modification") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "customer_credit_transactions" ADD CONSTRAINT "fk_cct_user_registration" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- credit_collection_assignments
ALTER TABLE "credit_collection_assignments" ADD CONSTRAINT "fk_cca_assigned_to" FOREIGN KEY ("assigned_to") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "credit_collection_assignments" ADD CONSTRAINT "fk_cca_customer" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "credit_collection_assignments" ADD CONSTRAINT "fk_cca_transaction" FOREIGN KEY ("collection_transaction_id") REFERENCES "customer_credit_transactions"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "credit_collection_assignments" ADD CONSTRAINT "fk_cca_user_registration" FOREIGN KEY ("user_id_registration") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- =============================================================================
-- FIN DE LA MIGRACIÓN CONSOLIDADA
-- =============================================================================
