const { Pool } = require('pg');
require('dotenv').config();

// ================================================================
// CONFIGURACION DE BASE DE DATOS
// ================================================================
// LOCAL (development):  conecta a localhost:5432/db_alo_ganagas
// DOCKER (production):  conecta via red interna Docker (sin SSL)
// RAILWAY (production): conecta via DATABASE_URL con SSL
// ================================================================

const isProduction = process.env.NODE_ENV === 'production';

// Detectar si la DB esta en red Docker (no necesita SSL)
const isDockerDb = process.env.DB_HOST === 'postgres' ||
  (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('@postgres:'));

// DB_SSL permite forzar o desactivar SSL explicitamente
const getSslConfig = () => {
  if (process.env.DB_SSL === 'false') return false;
  if (process.env.DB_SSL === 'true') return { rejectUnauthorized: false };
  return (isProduction && !isDockerDb) ? { rejectUnauthorized: false } : false;
};

const poolConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ssl: getSslConfig()
    }
  : {
      host: process.env.DB_HOST,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      port: process.env.DB_PORT
    };

// --- Detectar a que base de datos estamos conectando ---
const getDbInfo = () => {
  if (process.env.DATABASE_URL) {
    try {
      const url = new URL(process.env.DATABASE_URL);
      return { host: url.hostname, port: url.port, name: url.pathname.slice(1) };
    } catch {
      return { host: 'desconocido', port: '?', name: '?' };
    }
  }
  return {
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || '5432',
    name: process.env.DB_NAME || 'db_alo_ganagas'
  };
};

const dbInfo = getDbInfo();
const isLocalDb = dbInfo.host === 'localhost' || dbInfo.host === '127.0.0.1';
const isDockerNetwork = dbInfo.host === 'postgres';

// --- Advertencia de seguridad ---
// Si estamos en desarrollo pero conectando a una DB remota, avisar
if (!isProduction && !isLocalDb) {
  console.warn('\n============================================================');
  console.warn('  ADVERTENCIA: Estas en modo DEVELOPMENT pero la base de');
  console.warn(`  datos apunta a un host REMOTO: ${dbInfo.host}`);
  console.warn('  Verifica tu archivo .env para evitar afectar produccion.');
  console.warn('============================================================\n');
}

const pool = new Pool(poolConfig);

// Configurar timezone de Lima (UTC-5) en cada conexion
// Esto asegura que CURRENT_DATE, NOW(), etc. usen la hora de Peru
pool.on('connect', (client) => {
  client.query("SET timezone = 'America/Lima'");
});

// Exportar pool y metadata para uso en el banner de inicio
pool.dbInfo = dbInfo;
pool.isLocalDb = isLocalDb;
pool.isDockerNetwork = isDockerNetwork;

module.exports = pool;
