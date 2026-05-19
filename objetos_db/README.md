# Objetos de Base de Datos - Alo Ganagas

Este directorio contiene los scripts SQL para crear objetos de base de datos que **Prisma no gestiona**.

## Archivos

| Archivo | Descripción | Cantidad |
|---------|-------------|----------|
| `01_funciones.sql` | Funciones PL/pgSQL | 6 |
| `02_triggers.sql` | Triggers | 7 |
| `03_indices_parciales.sql` | Índices con condición WHERE | 3 |
| `04_check_constraints.sql` | Restricciones CHECK | 21 |
| `00_ejecutar_todo.sql` | Script maestro | - |

## Orden de Ejecución

**IMPORTANTE:** Ejecutar DESPUÉS de las migraciones de Prisma.

### Opción 1: Script maestro (recomendado)

```bash
cd backend/objetos_db
psql -h localhost -U postgres -d db_alo_ganagas -f 00_ejecutar_todo.sql
```

### Opción 2: Ejecutar individualmente

```bash
cd backend/objetos_db
psql -h localhost -U postgres -d db_alo_ganagas -f 01_funciones.sql
psql -h localhost -U postgres -d db_alo_ganagas -f 02_triggers.sql
psql -h localhost -U postgres -d db_alo_ganagas -f 03_indices_parciales.sql
psql -h localhost -U postgres -d db_alo_ganagas -f 04_check_constraints.sql
```

### Opción 3: Windows con contraseña

```batch
set PGPASSWORD=sql
"C:\Program Files\PostgreSQL\17\bin\psql.exe" -h localhost -U postgres -d db_alo_ganagas -f 00_ejecutar_todo.sql
```

## Flujo completo para nueva instalación

```bash
# 1. Crear base de datos
createdb -U postgres db_alo_ganagas

# 2. Ejecutar migraciones de Prisma
cd backend
npx prisma migrate deploy
# o
npx prisma db push

# 3. Ejecutar objetos de BD
cd objetos_db
psql -h localhost -U postgres -d db_alo_ganagas -f 00_ejecutar_todo.sql

# 4. (Opcional) Ejecutar seeds
cd ..
npx prisma db seed
```

## Objetos incluidos

### Funciones (6)
- `generate_referral_code()` - Genera código ALO-XXXXX para clientes
- `generate_maintenance_request_number()` - Genera MNT-YYYYMMDD-NNN
- `generate_maintenance_schedule_number()` - Genera SCH-YYYYMMDD-NNN
- `generate_maintenance_service_number()` - Genera SRV-YYYYMMDD-NNN
- `update_request_status_on_schedule()` - Actualiza estado de solicitud
- `update_customer_on_service_complete()` - Actualiza cliente post-servicio

### Triggers (7)
- `trg_generate_referral_code` → customers (BEFORE INSERT)
- `trg_generate_request_number` → maintenance_requests (BEFORE INSERT)
- `trg_generate_schedule_number` → maintenance_schedules (BEFORE INSERT)
- `trg_update_request_on_schedule` → maintenance_schedules (AFTER INSERT)
- `trg_generate_service_number` → maintenance_services (BEFORE INSERT)
- `trg_update_customer_on_service` → maintenance_services (AFTER INSERT/UPDATE)

### Índices Parciales (3)
- `idx_notifications_user_unread` - Notificaciones no leídas
- `idx_osinergmin_expiration` - Docs con fecha expiración
- `idx_osinergmin_published_active` - Docs publicados activos

### Check Constraints (21)
Validaciones de datos para: attendances, bank_accounts, brands, customers, loan_returns, mobile_wallet_configs, order_payments, osinergmin_documents, payment_method_configs, products.
