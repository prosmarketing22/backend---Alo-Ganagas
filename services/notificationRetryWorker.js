// ============================================================
// Notification Retry Worker
// Reintenta envíos FCM fallidos almacenados en la tabla notification_failures.
// Corre cada INTERVAL_MS segundos. Silencioso si la tabla no existe.
// ============================================================
const pool = require('../config/db');
const pushNotificationService = require('./pushNotificationService');

const INTERVAL_MS = 60 * 1000; // cada 60 segundos
const MAX_RETRY_COUNT = 5;     // luego de 5 intentos se marca como abandoned
const BATCH_SIZE = 20;          // máximo a procesar por ciclo
const MIN_AGE_SECONDS = 30;     // esperar al menos 30s desde el último intento

let timer = null;
let isRunning = false;
let tableMissing = false;

const ensureTable = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS notification_failures (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        payload JSONB NOT NULL,
        error_message TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        last_retry_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_notification_failures_status
      ON notification_failures(status, last_retry_at)
    `);
    tableMissing = false;
  } catch (err) {
    console.warn('[notification-retry-worker] No se pudo asegurar la tabla:', err.message);
    tableMissing = true;
  }
};

const processBatch = async () => {
  if (isRunning) return;
  if (tableMissing) return;
  isRunning = true;

  try {
    const result = await pool.query(
      `SELECT id, user_id, payload, retry_count
       FROM notification_failures
       WHERE status = 'pending'
         AND retry_count < $1
         AND (last_retry_at IS NULL OR last_retry_at < NOW() - INTERVAL '${MIN_AGE_SECONDS} seconds')
       ORDER BY created_at ASC
       LIMIT $2`,
      [MAX_RETRY_COUNT, BATCH_SIZE]
    );

    if (result.rows.length === 0) {
      return;
    }

    console.log(`[notification-retry-worker] Procesando ${result.rows.length} notificaciones fallidas`);

    for (const row of result.rows) {
      try {
        const ok = await pushNotificationService.retryFailure(row);

        if (ok) {
          await pool.query(
            `UPDATE notification_failures
             SET status = 'sent', last_retry_at = NOW(), updated_at = NOW(),
                 retry_count = retry_count + 1
             WHERE id = $1`,
            [row.id]
          );
        } else {
          const newRetryCount = row.retry_count + 1;
          const newStatus = newRetryCount >= MAX_RETRY_COUNT ? 'abandoned' : 'pending';
          await pool.query(
            `UPDATE notification_failures
             SET retry_count = $1, status = $2, last_retry_at = NOW(), updated_at = NOW()
             WHERE id = $3`,
            [newRetryCount, newStatus, row.id]
          );
        }
      } catch (err) {
        console.error(`[notification-retry-worker] Error procesando id=${row.id}:`, err.message);
      }
    }
  } catch (err) {
    // Si la tabla no existe, marcarla como faltante para no spammear
    if (err.code === '42P01') {
      console.warn('[notification-retry-worker] Tabla notification_failures no existe. Deshabilitado.');
      tableMissing = true;
    } else {
      console.error('[notification-retry-worker] Error en batch:', err.message);
    }
  } finally {
    isRunning = false;
  }
};

const start = async () => {
  if (timer) return;
  await ensureTable();
  // Primer ciclo después de un pequeño delay para no competir con arranque
  timer = setInterval(processBatch, INTERVAL_MS);
  console.log(`[notification-retry-worker] Iniciado (intervalo: ${INTERVAL_MS / 1000}s)`);
};

const stop = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
    console.log('[notification-retry-worker] Detenido');
  }
};

module.exports = { start, stop };
