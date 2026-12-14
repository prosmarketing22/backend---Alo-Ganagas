const bcrypt = require('bcrypt');
const pool = require('../config/db');
const { encrypt, decrypt } = require('../utils/secretBox');

// ============================================================
// CONTRASEÑA DEL CLIENTE, RECUPERABLE (para enviarle su acceso a la App)
//
// users.password guarda solo el hash (bcrypt): sirve para validar el ingreso
// pero no se puede leer. Para que el mensaje de WhatsApp lleve la contraseña
// del usuario del cliente, cada vez que esa contraseña se fija o se usa se
// guarda además una copia CIFRADA (AES-256-GCM, utils/secretBox) en
// customer_app_access.password_enc.
//
// - Solo clientes (fila en customers); nunca contraseñas del personal.
// - Al leerla se compara con el hash: si la contraseña cambió por un camino
//   que no la guardó, la copia no se usa y se renueva en el siguiente ingreso.
// - Las cuentas creadas antes de esto no tienen copia (el hash no se puede
//   revertir): se toma la primera vez que el cliente ingresa a la App o cuando
//   se le cambia la contraseña.
// ============================================================

const SOURCES = {
  CREACION: 'CREACION',               // la escribió el personal al crear el cliente
  EDICION: 'EDICION',                 // la cambió el personal al editar el cliente
  REGISTRO: 'REGISTRO',               // el cliente se registró desde la App
  INGRESO: 'INGRESO',                 // se tomó cuando el cliente ingresó a la App
  RESTABLECIMIENTO: 'RESTABLECIMIENTO', // el cliente la cambió con «¿Olvidaste tu contraseña?»
  ACCESO_APP: 'ACCESO_APP',           // se generó o escribió al enviar el acceso
  USUARIOS: 'USUARIOS'                // la cambió Gerencia en Usuarios
};

const UPSERT_SET = `
  ON CONFLICT (customer_id) DO UPDATE
    SET password_enc = EXCLUDED.password_enc,
        password_set_at = EXCLUDED.password_set_at,
        password_set_by = EXCLUDED.password_set_by,
        password_source = EXCLUDED.password_source,
        updated_at = NOW()
`;

/**
 * Guarda (cifrada) la contraseña del cliente. Si el usuario no es un cliente no hace nada.
 * Usa la conexión recibida para quedar dentro de la misma transacción que cambia el hash.
 * @param {Object} db pool o client de una transacción
 * @param {{ customerId?: number, userId?: number, plain: string, actorId?: number, source: string }} params
 * @returns {Promise<boolean>} true si se guardó
 */
const remember = async (db, { customerId, userId, plain, actorId = null, source }) => {
  if (!plain || (!customerId && !userId)) return false;
  const byCustomer = Boolean(customerId);
  const result = await db.query(`
    INSERT INTO customer_app_access (customer_id, password_enc, password_set_at, password_set_by, password_source, updated_at)
    SELECT c.id, $2, NOW(), $3, $4, NOW()
    FROM customers c
    WHERE ${byCustomer ? 'c.id' : 'c.user_id'} = $1
    ${UPSERT_SET}
  `, [byCustomer ? customerId : userId, encrypt(String(plain)), actorId || null, source || null]);
  return result.rowCount > 0;
};

/**
 * Igual que remember, pero nunca hace fallar la operación principal (crear o editar
 * el cliente, restablecer la contraseña…): si no se puede guardar, solo lo registra
 * en el log. Dentro de una transacción usa un SAVEPOINT para no abortarla.
 * @param {Object|null} client client de la transacción en curso, o null para usar el pool
 */
const rememberQuietly = async (client, params) => {
  if (!params?.plain) return false;
  if (!client) {
    try {
      return await remember(pool, params);
    } catch (error) {
      console.error('No se pudo guardar la contraseña del cliente:', error.message);
      return false;
    }
  }
  await client.query('SAVEPOINT customer_password_vault');
  try {
    const saved = await remember(client, params);
    await client.query('RELEASE SAVEPOINT customer_password_vault');
    return saved;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT customer_password_vault');
    console.error('No se pudo guardar la contraseña del cliente:', error.message);
    return false;
  }
};

/**
 * Ingreso de un cliente con su contraseña (ya validada contra el hash): renueva la
 * copia si no existe o es distinta. Así las cuentas antiguas quedan con su contraseña
 * desde su primer ingreso.
 * @returns {Promise<{ customerId: number|null, captured: boolean }>}
 */
const captureOnLogin = async (userId, plain, source = SOURCES.INGRESO) => {
  const result = await pool.query(`
    SELECT c.id AS customer_id, a.password_enc
    FROM customers c
    LEFT JOIN customer_app_access a ON a.customer_id = c.id
    WHERE c.user_id = $1 AND c.status <> 'deleted'
    ORDER BY c.id
    LIMIT 1
  `, [userId]);
  const row = result.rows[0];
  if (!row) return { customerId: null, captured: false };
  if (!plain || (row.password_enc && decrypt(row.password_enc) === plain)) {
    return { customerId: row.customer_id, captured: false };
  }
  await remember(pool, { customerId: row.customer_id, plain, actorId: userId, source });
  return { customerId: row.customer_id, captured: true };
};

/**
 * Contraseña vigente del cliente, o null si no hay copia o ya no coincide con su hash.
 * @param {{ password_enc?: string, password_hash?: string }} account
 */
const readVerified = async ({ password_enc: encrypted, password_hash: hash }) => {
  if (!encrypted || !hash) return null;
  const plain = decrypt(encrypted);
  if (!plain) return null;
  return (await bcrypt.compare(plain, hash)) ? plain : null;
};

module.exports = {
  SOURCES,
  remember,
  rememberQuietly,
  captureOnLogin,
  readVerified
};
