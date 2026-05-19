@echo off
chcp 65001 >nul
echo ============================================
echo  Ejecutando objetos de BD - Alo Ganagas
echo ============================================
echo.

set PGPASSWORD=sql
set PSQL="C:\Program Files\PostgreSQL\17\bin\psql.exe"
set DB=db_alo_ganagas
set HOST=localhost
set USER=postgres

echo Conectando a %DB%...
echo.

cd /d "%~dp0"

echo [1/4] Ejecutando funciones...
%PSQL% -h %HOST% -U %USER% -d %DB% -f "01_funciones.sql" -q
if %ERRORLEVEL% NEQ 0 (
    echo ERROR: Fallo al crear funciones
    pause
    exit /b 1
)
echo       OK

echo [2/4] Ejecutando triggers...
%PSQL% -h %HOST% -U %USER% -d %DB% -f "02_triggers.sql" -q
if %ERRORLEVEL% NEQ 0 (
    echo ERROR: Fallo al crear triggers
    pause
    exit /b 1
)
echo       OK

echo [3/4] Ejecutando indices parciales...
%PSQL% -h %HOST% -U %USER% -d %DB% -f "03_indices_parciales.sql" -q
if %ERRORLEVEL% NEQ 0 (
    echo ERROR: Fallo al crear indices
    pause
    exit /b 1
)
echo       OK

echo [4/4] Ejecutando check constraints...
%PSQL% -h %HOST% -U %USER% -d %DB% -f "04_check_constraints.sql" -q
if %ERRORLEVEL% NEQ 0 (
    echo ERROR: Fallo al crear constraints
    pause
    exit /b 1
)
echo       OK

echo.
echo ============================================
echo  Todos los objetos creados exitosamente!
echo ============================================
echo.
pause
