const pool = require('../config/db');

// ============================================================
// LEGAL MODEL - Documentos legales publicos (Politica de Privacidad
// y Terminos de Uso). Contenido editable por GERENTE y consultable
// publicamente (requisito de Google Play Console).
// ============================================================

// Tipos de documento soportados
const DOC_TYPES = ['privacy', 'terms'];

// Contenido por defecto (se inserta la primera vez que arranca el backend).
const DEFAULTS = {
  privacy: {
    title: 'Política de Privacidad',
    content: `POLÍTICA DE PRIVACIDAD - ALÓ GANAGAS

Última actualización: se indica en la parte superior de esta página.

En Aló Ganagas valoramos y protegemos tu privacidad. Esta política explica qué datos recopilamos, cómo los usamos y cuáles son tus derechos.

1. DATOS QUE RECOPILAMOS
Recopilamos la información que nos proporcionas al registrarte y usar la aplicación:
- Nombre completo, número de teléfono y correo electrónico.
- Dirección de entrega y ubicación asociada a tus pedidos.
- Historial de pedidos, préstamos de envases y datos de tu cuenta.

2. USO DE LA INFORMACIÓN
Usamos tus datos para:
- Procesar y entregar tus pedidos de gas.
- Gestionar tu cuenta, préstamos de envases y programa de beneficios.
- Enviarte notificaciones sobre el estado de tus pedidos.
- Mejorar la calidad de nuestro servicio.

3. NOTIFICACIONES
La aplicación puede enviarte notificaciones push para informarte sobre tus pedidos y novedades. Puedes desactivarlas desde la configuración de tu dispositivo.

4. COMPARTIR INFORMACIÓN
No vendemos ni alquilamos tus datos personales. Solo compartimos información con el personal de reparto necesario para completar tus entregas.

5. SEGURIDAD
Aplicamos medidas de seguridad razonables para proteger tu información contra accesos no autorizados.

6. TUS DERECHOS
Puedes solicitar el acceso, la corrección o la eliminación de tus datos personales escribiéndonos a nuestro canal de contacto.

7. CONTACTO
Para cualquier consulta sobre esta política, contáctanos a través de los medios oficiales de Aló Ganagas.`
  },
  terms: {
    title: 'Términos y Condiciones de Uso',
    content: `TÉRMINOS Y CONDICIONES DE USO - ALÓ GANAGAS

Última actualización: se indica en la parte superior de esta página.

Al usar la aplicación Aló Ganagas aceptas los siguientes términos y condiciones.

1. USO DE LA APLICACIÓN
La aplicación permite a los clientes solicitar pedidos de gas, consultar su historial y gestionar sus beneficios. Te comprometes a proporcionar información veraz y a usar la aplicación de forma lícita.

2. CUENTA DE USUARIO
Eres responsable de mantener la confidencialidad de tus credenciales de acceso y de toda actividad realizada desde tu cuenta.

3. PEDIDOS Y ENTREGAS
Los pedidos están sujetos a disponibilidad y a la cobertura de nuestra zona de reparto. Los precios y condiciones pueden variar y se mostrarán antes de confirmar el pedido.

4. PRÉSTAMO DE ENVASES
Los envases entregados en calidad de préstamo siguen siendo propiedad de Aló Ganagas y deben ser devueltos según las condiciones acordadas.

5. PROGRAMA DE BENEFICIOS
Los beneficios y bonificaciones se rigen por las condiciones vigentes, que pueden ser actualizadas por Aló Ganagas.

6. RESPONSABILIDAD
Aló Ganagas no se responsabiliza por interrupciones del servicio ajenas a su control ni por el mal uso de la aplicación por parte del usuario.

7. MODIFICACIONES
Podemos actualizar estos términos en cualquier momento. El uso continuado de la aplicación implica la aceptación de los cambios.

8. CONTACTO
Para consultas sobre estos términos, contáctanos a través de los medios oficiales de Aló Ganagas.`
  }
};

/**
 * Crea la tabla legal_documents si no existe y siembra el contenido por defecto.
 * Se ejecuta al arrancar el backend (idempotente).
 */
const ensureTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS legal_documents (
      id SERIAL PRIMARY KEY,
      doc_type VARCHAR(20) UNIQUE NOT NULL,
      title VARCHAR(150) NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP DEFAULT NOW(),
      user_id_modification INTEGER
    )
  `);

  // Sembrar defaults sin sobrescribir contenido existente
  for (const type of DOC_TYPES) {
    const def = DEFAULTS[type];
    await pool.query(
      `INSERT INTO legal_documents (doc_type, title, content)
       VALUES ($1, $2, $3)
       ON CONFLICT (doc_type) DO NOTHING`,
      [type, def.title, def.content]
    );
  }
};

/**
 * Obtener ambos documentos (privacy y terms).
 */
const getAll = async () => {
  const result = await pool.query(
    `SELECT doc_type, title, content, updated_at
     FROM legal_documents
     ORDER BY doc_type ASC`
  );
  return result.rows;
};

/**
 * Obtener un documento por tipo.
 */
const getByType = async (type) => {
  const result = await pool.query(
    `SELECT doc_type, title, content, updated_at
     FROM legal_documents
     WHERE doc_type = $1`,
    [type]
  );
  return result.rows[0] || null;
};

/**
 * Crear o actualizar un documento por tipo (upsert).
 */
const upsert = async (type, { title, content }, userId) => {
  const def = DEFAULTS[type] || {};
  const result = await pool.query(
    `INSERT INTO legal_documents (doc_type, title, content, updated_at, user_id_modification)
     VALUES ($1, $2, $3, NOW(), $4)
     ON CONFLICT (doc_type) DO UPDATE
       SET title = EXCLUDED.title,
           content = EXCLUDED.content,
           updated_at = NOW(),
           user_id_modification = EXCLUDED.user_id_modification
     RETURNING doc_type, title, content, updated_at`,
    [type, title || def.title || type, content || '', userId || null]
  );
  return result.rows[0];
};

module.exports = {
  DOC_TYPES,
  DEFAULTS,
  ensureTable,
  getAll,
  getByType,
  upsert
};
