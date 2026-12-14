const pool = require('../config/db');
const {
  DEFAULT_DOWNLOAD_URL,
  DEFAULT_TEMPLATE_NAME,
  DEFAULT_TEMPLATE_BODY
} = require('../utils/appAccessTemplate');

// ============================================================
// ACCESO A LA APP POR WHATSAPP - Migración automática (aditiva)
//
// No es una integración con WhatsApp: se abre WhatsApp con el mensaje ya
// escrito ("clic para chatear") y el usuario confirma qué pasó.
//
// - users.first_login_at          Primer ingreso a la App = cuenta activada.
// - app_access_settings           Una fila (id = 1): enlace de descarga.
// - app_access_templates          Plantillas del mensaje (las administra el GERENTE).
// - customer_app_access           Contraseña del usuario del cliente, CIFRADA
//                                 (utils/secretBox), para enviarla en el mensaje
//                                 (ver models/customerPasswordVault.js).
// - customer_app_access_sends     Cada envío (intento): quién, a qué número,
//                                 con qué plantilla y su estado:
//                                 PREPARADO  se abrió WhatsApp con el mensaje
//                                 ENVIADO    WhatsApp lo recibió (✓)
//                                 ENTREGADO  llegó al celular del cliente (✓✓)
//                                 ERROR      no se pudo enviar
// ============================================================

const columnExists = async (client, table, column) => {
  const result = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return result.rows.length > 0;
};

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // ---------- Primer ingreso (activación de la cuenta) ----------
    const hasFirstLogin = await columnExists(client, 'users', 'first_login_at');
    if (!hasFirstLogin) {
      await client.query('ALTER TABLE users ADD COLUMN first_login_at TIMESTAMPTZ');
      // Relleno (solo la primera vez) con la evidencia real de uso de la App más antigua:
      // último ingreso registrado, primer pedido hecho por el propio cliente o el primer
      // token de notificaciones de su celular. Sin evidencia, queda sin activar.
      await client.query(`
        UPDATE users u
        SET first_login_at = ev.first_seen
        FROM (
          SELECT
            u2.id,
            LEAST(
              u2.last_login,
              (SELECT MIN(o.order_datetime) FROM orders o WHERE o.user_id_register = u2.id),
              (SELECT MIN(t.created_at) FROM user_push_tokens t WHERE t.user_id = u2.id)
            ) AS first_seen
          FROM users u2
        ) ev
        WHERE ev.id = u.id AND ev.first_seen IS NOT NULL AND u.first_login_at IS NULL
      `);
    }

    // ---------- Configuración general ----------
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_access_settings (
        id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        download_url VARCHAR(500) NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await client.query(
      `INSERT INTO app_access_settings (id, download_url) VALUES (1, $1) ON CONFLICT (id) DO NOTHING`,
      [DEFAULT_DOWNLOAD_URL]
    );

    // ---------- Plantillas ----------
    await client.query(`
      CREATE TABLE IF NOT EXISTS app_access_templates (
        id SERIAL PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        body TEXT NOT NULL,
        is_default BOOLEAN NOT NULL DEFAULT false,
        is_active BOOLEAN NOT NULL DEFAULT true,
        user_id_registration INTEGER REFERENCES users(id) ON DELETE SET NULL,
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id) ON DELETE SET NULL,
        date_time_modification TIMESTAMPTZ,
        -- La plantilla predeterminada siempre está activa
        CONSTRAINT app_access_templates_default_active CHECK (NOT is_default OR is_active)
      )
    `);
    // Una sola predeterminada
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_app_access_templates_default
      ON app_access_templates (is_default) WHERE is_default
    `);
    const templates = await client.query('SELECT COUNT(*)::int AS total FROM app_access_templates');
    if (templates.rows[0].total === 0) {
      await client.query(
        `INSERT INTO app_access_templates (name, body, is_default, is_active) VALUES ($1, $2, true, true)`,
        [DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_BODY]
      );
    }

    // ---------- Contraseña del cliente (cifrada) ----------
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_app_access (
        customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
        password_enc TEXT,
        password_set_at TIMESTAMPTZ,
        password_set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        password_source VARCHAR(20),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Primera versión: guardaba solo una contraseña temporal (temp_password_*)
    for (const column of ['enc', 'set_at', 'set_by']) {
      if (await columnExists(client, 'customer_app_access', `temp_password_${column}`)) {
        await client.query(`ALTER TABLE customer_app_access RENAME COLUMN temp_password_${column} TO password_${column}`);
      }
    }
    await client.query('ALTER TABLE customer_app_access ADD COLUMN IF NOT EXISTS password_source VARCHAR(20)');

    // ---------- Envíos (intentos) ----------
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_app_access_sends (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        is_resend BOOLEAN NOT NULL DEFAULT false,
        phone VARCHAR(20) NOT NULL,
        template_id INTEGER REFERENCES app_access_templates(id) ON DELETE SET NULL,
        template_name VARCHAR(80),
        password_mode VARCHAR(10) NOT NULL
          CHECK (password_mode IN ('KEEP', 'NEW', 'CUSTOM', 'NONE')),
        includes_password BOOLEAN NOT NULL DEFAULT false,
        password_changed BOOLEAN NOT NULL DEFAULT false,
        -- Mensaje enviado con la contraseña oculta (nunca se guarda en texto claro)
        message_preview TEXT,
        status VARCHAR(12) NOT NULL DEFAULT 'PREPARADO'
          CHECK (status IN ('PREPARADO', 'ENVIADO', 'ENTREGADO', 'ERROR')),
        error_reason VARCHAR(255),
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_role VARCHAR(20),
        prepared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ,
        delivered_at TIMESTAMPTZ,
        failed_at TIMESTAMPTZ,
        confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        confirmed_at TIMESTAMPTZ,
        CONSTRAINT uq_app_access_sends_attempt UNIQUE (customer_id, attempt_number)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_access_sends_customer
      ON customer_app_access_sends (customer_id, prepared_at DESC, id DESC)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_access_sends_prepared
      ON customer_app_access_sends (prepared_at DESC, id DESC)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_access_sends_user
      ON customer_app_access_sends (user_id, prepared_at DESC)
    `);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

module.exports = { ensureSchema };
