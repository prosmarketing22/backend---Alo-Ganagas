-- ============================================
-- SCRIPT MAESTRO - db_alo_ganagas
-- Ejecuta todos los objetos de BD en orden
-- ============================================
--
-- ORDEN DE EJECUCIÓN:
-- 1. Funciones (requeridas por los triggers)
-- 2. Triggers (dependen de las funciones)
-- 3. Índices parciales
-- 4. Check constraints
--
-- INSTRUCCIONES:
-- Ejecutar este archivo después de correr las migraciones de Prisma:
--   npx prisma migrate deploy
--   npx prisma db push
--
-- Luego ejecutar:
--   psql -h localhost -U postgres -d db_alo_ganagas -f 00_ejecutar_todo.sql
-- ============================================

\echo '============================================'
\echo 'Iniciando creación de objetos de BD...'
\echo '============================================'

\echo ''
\echo '>>> 1/4 Creando FUNCIONES...'
\i 01_funciones.sql
\echo '    Funciones creadas correctamente.'

\echo ''
\echo '>>> 2/4 Creando TRIGGERS...'
\i 02_triggers.sql
\echo '    Triggers creados correctamente.'

\echo ''
\echo '>>> 3/4 Creando ÍNDICES PARCIALES...'
\i 03_indices_parciales.sql
\echo '    Índices parciales creados correctamente.'

\echo ''
\echo '>>> 4/4 Creando CHECK CONSTRAINTS...'
\i 04_check_constraints.sql
\echo '    Check constraints creados correctamente.'

\echo ''
\echo '============================================'
\echo 'Todos los objetos creados exitosamente!'
\echo '============================================'
