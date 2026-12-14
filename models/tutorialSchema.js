const pool = require('../config/db');

// ============================================================
// VIDEOTUTORIALES Y BENEFICIOS - Migración automática (aditiva)
//
// - tutorial_sections  Secciones que ve el cliente (nombre + descripción),
//                      ordenables y activables por el GERENTE.
// - tutorials          Contenidos de cada sección: VIDEO (archivo subido o
//                      enlace de YouTube / Vimeo / Drive), PDF o ENLACE, con
//                      portada, orden, activo/inactivo y contador de vistas.
//
// Los archivos (video, PDF, portada) viven en el almacenamiento S3 bajo
// tutorials/… y se sirven por /uploads/… Así Gerencia publica contenido
// nuevo sin actualizar el APK.
// ============================================================

const ensureSchema = async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS tutorial_sections (
        id SERIAL PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        description VARCHAR(300),
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT true,
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS tutorials (
        id SERIAL PRIMARY KEY,
        section_id INTEGER NOT NULL REFERENCES tutorial_sections(id) ON DELETE CASCADE,
        title VARCHAR(120) NOT NULL,
        description TEXT,
        content_type VARCHAR(10) NOT NULL CHECK (content_type IN ('VIDEO', 'PDF', 'LINK')),
        file_path VARCHAR(500),
        file_name VARCHAR(255),
        file_mime VARCHAR(100),
        file_size BIGINT,
        external_url VARCHAR(1000),
        cover_path VARCHAR(500),
        duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT true,
        view_count INTEGER NOT NULL DEFAULT 0,
        published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_registration INTEGER REFERENCES users(id),
        date_time_registration TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        user_id_modification INTEGER REFERENCES users(id),
        date_time_modification TIMESTAMPTZ,
        -- Un contenido siempre tiene algo que abrir: un archivo o un enlace
        CONSTRAINT tutorials_has_content CHECK (file_path IS NOT NULL OR external_url IS NOT NULL)
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tutorials_section_order
      ON tutorials (section_id, sort_order, id)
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
