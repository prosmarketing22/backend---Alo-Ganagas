const bcrypt = require('bcrypt');
const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');
const passwordVault = require('./customerPasswordVault');
const { APP_ACCESS_JOINS, APP_ACCESS_COLUMNS, APP_STATUSES, APP_STATUS_SQL } = require('./appAccessSql');
const { searchHaystackSql, customerSearchColumns, searchConditions, digitsSql } = require('../utils/textSearch');
const {
  DEFAULT_DOWNLOAD_URL,
  includesCredentials,
  renderTemplate,
  generateTempPassword,
  toWhatsAppNumber,
  buildWhatsAppUrl
} = require('../utils/appAccessTemplate');

// ============================================================
// ACCESO A LA APP POR WHATSAPP - modelo
//
// Flujo de un envío:
//   1. prepareSend   arma el mensaje con las credenciales, registra el intento
//                    (PREPARADO) y devuelve el enlace que abre WhatsApp.
//   2. confirmSend   el usuario confirma lo que vio en WhatsApp:
//                    ENVIADO (✓), ENTREGADO (✓✓) o ERROR.
//   3. La cuenta queda ACTIVADA cuando el cliente ingresa (authController).
//
// Reenviar = nuevo intento sobre la MISMA cuenta (customers.user_id): nunca
// se crean usuarios ni clientes.
//
// Contraseña: el mensaje lleva la contraseña del usuario del cliente, tomada
// de su copia cifrada (models/customerPasswordVault.js) y verificada contra el
// hash. Si la cuenta es anterior y aún no tiene copia, se puede escribir su
// contraseña (si coincide no cambia nada) o generar una nueva.
// ============================================================

const PASSWORD_MODES = ['KEEP', 'NEW', 'CUSTOM', 'NONE'];
const SEND_STATUSES = ['PREPARADO', 'ENVIADO', 'ENTREGADO', 'ERROR'];
const MASK = '••••••••';
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 50;

// Cambios de estado permitidos al confirmar (ENTREGADO es final)
const TRANSITIONS = {
  PREPARADO: ['ENVIADO', 'ENTREGADO', 'ERROR'],
  ENVIADO: ['ENTREGADO', 'ERROR'],
  ERROR: ['ENVIADO', 'ENTREGADO'],
  ENTREGADO: []
};

/** Error con código HTTP para el controlador */
const fail = (status, code, message) => {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
};

const LIMA_DAY = (column) => `(${column} AT TIME ZONE 'America/Lima')::date`;

// ------------------------------------------------------------
// Configuración y plantillas
// ------------------------------------------------------------

const getSettings = async (db = pool) => {
  const result = await db.query('SELECT download_url, updated_at FROM app_access_settings WHERE id = 1');
  return result.rows[0] || { download_url: DEFAULT_DOWNLOAD_URL, updated_at: null };
};

const updateSettings = async ({ download_url }, userId) => {
  const result = await pool.query(
    `INSERT INTO app_access_settings (id, download_url, updated_at, user_id_modification)
     VALUES (1, $1, NOW(), $2)
     ON CONFLICT (id) DO UPDATE
       SET download_url = EXCLUDED.download_url, updated_at = NOW(), user_id_modification = EXCLUDED.user_id_modification
     RETURNING download_url, updated_at`,
    [download_url, userId || null]
  );
  return result.rows[0];
};

const TEMPLATE_COLUMNS = `
  t.id, t.name, t.body, t.is_default, t.is_active,
  t.date_time_registration, t.date_time_modification,
  mu.full_name AS modified_by_name,
  (SELECT COUNT(*)::int FROM customer_app_access_sends s WHERE s.template_id = t.id) AS sends_count
`;

const listTemplates = async ({ activeOnly = false } = {}) => {
  const result = await pool.query(`
    SELECT ${TEMPLATE_COLUMNS}
    FROM app_access_templates t
    LEFT JOIN users mu ON mu.id = COALESCE(t.user_id_modification, t.user_id_registration)
    ${activeOnly ? 'WHERE t.is_active' : ''}
    ORDER BY t.is_default DESC, t.name ASC, t.id ASC
  `);
  return result.rows;
};

const getTemplate = async (id, db = pool) => {
  const result = await db.query(`
    SELECT ${TEMPLATE_COLUMNS}
    FROM app_access_templates t
    LEFT JOIN users mu ON mu.id = COALESCE(t.user_id_modification, t.user_id_registration)
    WHERE t.id = $1
  `, [id]);
  return result.rows[0] || null;
};

/** Valida nombre y texto. Devuelve { error } o { data } */
const validateTemplate = (input = {}, { partial = false } = {}) => {
  const data = {};
  if (!partial || input.name !== undefined) {
    const name = String(input.name || '').trim();
    if (!name) return { error: 'Escribe un nombre para la plantilla.' };
    if (name.length > 80) return { error: 'El nombre puede tener hasta 80 caracteres.' };
    data.name = name;
  }
  if (!partial || input.body !== undefined) {
    const body = String(input.body || '').replace(/\r\n/g, '\n').trim();
    if (!body) return { error: 'Escribe el mensaje de la plantilla.' };
    if (body.length > 3000) return { error: 'El mensaje puede tener hasta 3000 caracteres.' };
    if (!includesCredentials(body)) {
      return { error: 'El mensaje debe incluir las credenciales del cliente: agrega [CREDENCIALES] (o [USUARIO] y [CONTRASEÑA]).' };
    }
    data.body = body;
  }
  if (input.is_active !== undefined) data.is_active = Boolean(input.is_active);
  return { data };
};

const createTemplate = async ({ name, body, is_active = true }, userId) => {
  const result = await pool.query(
    `INSERT INTO app_access_templates (name, body, is_active, user_id_registration)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [name, body, is_active, userId || null]
  );
  return getTemplate(result.rows[0].id);
};

const updateTemplate = async (id, data, userId) => {
  const current = await getTemplate(id);
  if (!current) throw fail(404, 'TEMPLATE_NOT_FOUND', 'La plantilla no existe.');
  if (data.is_active === false && current.is_default) {
    throw fail(409, 'DEFAULT_TEMPLATE', 'La plantilla predeterminada no se puede desactivar. Elige otra como predeterminada primero.');
  }
  const fields = [];
  const values = [];
  Object.entries(data).forEach(([key, value]) => {
    values.push(value);
    fields.push(`${key} = $${values.length}`);
  });
  values.push(userId || null, id);
  await pool.query(
    `UPDATE app_access_templates
     SET ${fields.join(', ')}${fields.length ? ', ' : ''}user_id_modification = $${values.length - 1}, date_time_modification = NOW()
     WHERE id = $${values.length}`,
    values
  );
  return getTemplate(id);
};

const setDefaultTemplate = async (id, userId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query('SELECT id FROM app_access_templates WHERE id = $1 FOR UPDATE', [id]);
    if (!exists.rows[0]) throw fail(404, 'TEMPLATE_NOT_FOUND', 'La plantilla no existe.');
    await client.query('UPDATE app_access_templates SET is_default = false WHERE is_default AND id <> $1', [id]);
    await client.query(
      `UPDATE app_access_templates
       SET is_default = true, is_active = true, user_id_modification = $2, date_time_modification = NOW()
       WHERE id = $1`,
      [id, userId || null]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return getTemplate(id);
};

const deleteTemplate = async (id) => {
  const current = await getTemplate(id);
  if (!current) throw fail(404, 'TEMPLATE_NOT_FOUND', 'La plantilla no existe.');
  if (current.is_default) {
    throw fail(409, 'DEFAULT_TEMPLATE', 'La plantilla predeterminada no se puede eliminar. Elige otra como predeterminada primero.');
  }
  // Los envíos conservan el nombre de la plantilla (template_name)
  await pool.query('DELETE FROM app_access_templates WHERE id = $1', [id]);
};

// ------------------------------------------------------------
// Estado de acceso de un cliente
// ------------------------------------------------------------

/** Estado de App del cliente (mismas columnas que el listado de clientes) */
const getAccessSummary = async (customerId, db = pool) => {
  const result = await db.query(`
    SELECT c.id AS customer_id, ${APP_ACCESS_COLUMNS}
    FROM customers c
    JOIN users u ON u.id = c.user_id
    ${APP_ACCESS_JOINS}
    WHERE c.id = $1
  `, [customerId]);
  return result.rows[0] || null;
};

/** Datos del cliente y de su cuenta (con el hash de la contraseña: uso interno) */
const getCustomerAccount = async (db, customerId, { lock = false } = {}) => {
  const result = await db.query(`
    SELECT
      c.id, c.status, c.referral_code, c.address, c.district, c.customer_type,
      c.user_id_registration,
      u.id AS user_id, u.full_name, u.email, u.phone, u.status AS user_status,
      u.password AS password_hash, u.first_login_at,
      a.password_enc, a.password_set_at, a.password_source
    FROM customers c
    JOIN users u ON u.id = c.user_id
    LEFT JOIN customer_app_access a ON a.customer_id = c.id
    WHERE c.id = $1 AND c.status <> 'deleted'
    ${lock ? 'FOR UPDATE OF c' : ''}
  `, [customerId]);
  return result.rows[0] || null;
};

/**
 * Qué puede hacer el usuario con la contraseña en este envío.
 * - KEEP    enviar la contraseña del usuario del cliente (la vigente, sin cambiarla)
 * - NEW     generar una contraseña nueva (reemplaza la actual)
 * - CUSTOM  escribir la contraseña, solo si no hay copia: si coincide con la
 *           actual se guarda sin cambiar nada; si es distinta la reemplaza
 * - NONE    no incluir la contraseña
 * Una cuenta ya activada solo la puede cambiar Gerencia.
 */
const resolvePasswordState = async (account, actorRole) => {
  const storedPassword = await passwordVault.readVerified(account);
  const activated = Boolean(account.first_login_at);
  const selfRegistered = account.user_id_registration === null;
  const canChange = !activated || actorRole === 'GERENTE';

  const modes = storedPassword
    ? ['KEEP', ...(canChange ? ['NEW'] : []), 'NONE']
    : [...(canChange ? ['NEW'] : []), 'CUSTOM', 'NONE'];
  let defaultMode = 'NEW';
  if (storedPassword) defaultMode = 'KEEP';
  else if (activated || selfRegistered || !canChange) defaultMode = 'NONE';

  return {
    activated,
    self_registered: selfRegistered,
    can_change: canChange,
    modes,
    default_mode: defaultMode,
    stored_password: storedPassword,
    stored_password_set_at: storedPassword ? account.password_set_at : null,
    stored_password_source: storedPassword ? (account.password_source || passwordVault.SOURCES.ACCESO_APP) : null
  };
};

const SEND_COLUMNS = `
  s.id, s.customer_id, s.attempt_number, s.is_resend, s.phone, s.template_id, s.template_name,
  s.password_mode, s.includes_password, s.password_changed, s.message_preview,
  s.status, s.error_reason, s.user_id, s.user_role,
  s.prepared_at, s.sent_at, s.delivered_at, s.failed_at, s.confirmed_at,
  su.full_name AS user_name,
  cu.full_name AS confirmed_by_name
`;

const listCustomerSends = async (customerId, db = pool) => {
  const result = await db.query(`
    SELECT ${SEND_COLUMNS}
    FROM customer_app_access_sends s
    LEFT JOIN users su ON su.id = s.user_id
    LEFT JOIN users cu ON cu.id = s.confirmed_by
    WHERE s.customer_id = $1
    ORDER BY s.prepared_at DESC, s.id DESC
    LIMIT 50
  `, [customerId]);
  return result.rows;
};

/**
 * Todo lo que necesita la ventana "Enviar acceso" de un cliente.
 */
const getCustomerAccess = async (customerId, actor) => {
  const account = await getCustomerAccount(pool, customerId);
  if (!account) return null;
  const [summary, sends, settings, templates, password] = await Promise.all([
    getAccessSummary(customerId),
    listCustomerSends(customerId),
    getSettings(),
    listTemplates({ activeOnly: true }),
    resolvePasswordState(account, actor?.role_code)
  ]);
  return {
    customer: {
      id: account.id,
      full_name: account.full_name,
      email: account.email,
      phone: account.phone,
      address: account.address,
      district: account.district,
      referral_code: account.referral_code,
      customer_type: account.customer_type,
      is_active: account.status === 'active' && account.user_status === 'active'
    },
    access: summary,
    password,
    sends,
    download_url: settings.download_url,
    templates: templates.map(({ id, name, body, is_default }) => ({ id, name, body, is_default }))
  };
};

// ------------------------------------------------------------
// Envío
// ------------------------------------------------------------

/** Cambia (si hace falta) la contraseña del cliente y guarda su copia cifrada */
const setCustomerPassword = async (client, account, plain, { changeHash }, actor) => {
  if (changeHash) {
    const hash = await bcrypt.hash(plain, 10);
    await client.query(
      `UPDATE users
       SET password = $1, failed_login_attempts = 0, locked_until = NULL,
           user_id_modification = $2, date_time_modification = NOW()
       WHERE id = $3`,
      [hash, actor?.id || null, account.user_id]
    );
  }
  await passwordVault.remember(client, {
    customerId: account.id,
    plain,
    actorId: actor?.id || null,
    source: passwordVault.SOURCES.ACCESO_APP
  });
};

/**
 * Registra un intento de envío y devuelve el mensaje y el enlace de WhatsApp.
 * @param {Object} params { customerId, templateId, passwordMode, customPassword, phone, actor }
 */
const prepareSend = async ({ customerId, templateId, passwordMode, customPassword, phone, actor }) => {
  if (!PASSWORD_MODES.includes(passwordMode)) {
    throw fail(400, 'INVALID_PASSWORD_MODE', 'Elige qué hacer con la contraseña.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Bloquea al cliente: dos envíos a la vez no pisan la contraseña ni el número de intento
    const account = await getCustomerAccount(client, customerId, { lock: true });
    if (!account) throw fail(404, 'CUSTOMER_NOT_FOUND', 'Cliente no encontrado.');
    if (account.status !== 'active' || account.user_status !== 'active') {
      throw fail(409, 'CUSTOMER_INACTIVE', 'El cliente está inactivo: actívalo antes de enviarle el acceso (con la cuenta inactiva no puede ingresar).');
    }
    if (!account.email) throw fail(409, 'NO_EMAIL', 'El cliente no tiene correo: agrégalo para que pueda ingresar a la App.');

    const number = toWhatsAppNumber(phone || account.phone);
    if (!number) {
      throw fail(400, 'INVALID_PHONE', 'Ingresa un número de celular válido (9 dígitos, por ejemplo 987654321).');
    }

    const templateResult = templateId
      ? await client.query('SELECT id, name, body FROM app_access_templates WHERE id = $1 AND is_active', [templateId])
      : await client.query('SELECT id, name, body FROM app_access_templates WHERE is_default AND is_active LIMIT 1');
    const template = templateResult.rows[0];
    if (!template) throw fail(400, 'TEMPLATE_NOT_FOUND', 'La plantilla elegida no existe o está desactivada.');

    const state = await resolvePasswordState(account, actor?.role_code);
    if (!state.modes.includes(passwordMode)) {
      if (passwordMode === 'KEEP') {
        throw fail(409, 'PASSWORD_UNAVAILABLE', 'No se encontró la contraseña vigente del cliente (pudo cambiarla). Vuelve a abrir la ventana para ver las opciones.');
      }
      if (passwordMode === 'CUSTOM') {
        throw fail(409, 'PASSWORD_AVAILABLE', 'La contraseña del cliente ya está disponible: vuelve a abrir la ventana para enviarla.');
      }
      throw fail(403, 'PASSWORD_CHANGE_FORBIDDEN', 'El cliente ya activó su cuenta: solo Gerencia puede cambiar su contraseña.');
    }

    let password = null;
    let passwordChanged = false;
    if (passwordMode === 'KEEP') {
      password = state.stored_password;
    } else if (passwordMode === 'NEW') {
      password = generateTempPassword();
      await setCustomerPassword(client, account, password, { changeHash: true }, actor);
      passwordChanged = true;
    } else if (passwordMode === 'CUSTOM') {
      const typed = String(customPassword || '');
      if (typed.trim() !== typed || /\s/.test(typed)) {
        throw fail(400, 'INVALID_PASSWORD', 'La contraseña no puede tener espacios.');
      }
      if (typed.length < MIN_PASSWORD || typed.length > MAX_PASSWORD) {
        throw fail(400, 'INVALID_PASSWORD', `La contraseña debe tener entre ${MIN_PASSWORD} y ${MAX_PASSWORD} caracteres.`);
      }
      const isCurrent = await bcrypt.compare(typed, account.password_hash || '');
      if (!isCurrent && !state.can_change) {
        throw fail(403, 'PASSWORD_CHANGE_FORBIDDEN', 'Esa no es la contraseña del cliente. Como ya activó su cuenta, solo Gerencia puede cambiarla.');
      }
      password = typed;
      passwordChanged = !isCurrent;
      await setCustomerPassword(client, account, typed, { changeHash: !isCurrent }, actor);
    }

    if (passwordChanged) {
      await customerHistoryModel.log(client, {
        customerId: account.id,
        action: customerHistoryModel.ACTIONS.ACCESO_APP,
        changes: [{
          field: 'password',
          label: 'Contraseña de la App',
          from: null,
          to: passwordMode === 'NEW' ? 'Contraseña nueva generada' : 'Contraseña escrita por el usuario'
        }],
        actor,
        source: customerHistoryModel.SOURCES.CLIENTES,
        notes: 'Acceso a la App enviado por WhatsApp'
      });
    }

    const settings = await getSettings(client);
    const data = {
      full_name: account.full_name,
      email: account.email,
      referral_code: account.referral_code,
      download_url: settings.download_url
    };
    const message = renderTemplate(template.body, { ...data, password });
    const preview = password ? renderTemplate(template.body, { ...data, password: MASK }) : message;

    const meta = await client.query(`
      SELECT
        COALESCE(MAX(attempt_number), 0) + 1 AS next_attempt,
        COALESCE(BOOL_OR(status IN ('ENVIADO', 'ENTREGADO')), false) AS was_sent
      FROM customer_app_access_sends WHERE customer_id = $1
    `, [account.id]);

    const inserted = await client.query(`
      INSERT INTO customer_app_access_sends (
        customer_id, attempt_number, is_resend, phone, template_id, template_name,
        password_mode, includes_password, password_changed, message_preview,
        status, user_id, user_role
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PREPARADO', $11, $12)
      RETURNING id
    `, [
      account.id,
      meta.rows[0].next_attempt,
      meta.rows[0].was_sent,
      number,
      template.id,
      template.name,
      passwordMode,
      Boolean(password),
      passwordChanged,
      preview,
      actor?.id || null,
      actor?.role_code || null
    ]);

    await client.query('COMMIT');

    const sendId = inserted.rows[0].id;
    return {
      send: await getSend(sendId),
      access: await getAccessSummary(account.id),
      message,
      whatsapp_number: number,
      whatsapp_url: buildWhatsAppUrl(number, message),
      password_changed: passwordChanged
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const getSend = async (id, db = pool) => {
  const result = await db.query(`
    SELECT ${SEND_COLUMNS}
    FROM customer_app_access_sends s
    LEFT JOIN users su ON su.id = s.user_id
    LEFT JOIN users cu ON cu.id = s.confirmed_by
    WHERE s.id = $1
  `, [id]);
  return result.rows[0] || null;
};

/**
 * Confirma el resultado de un envío según lo que muestra WhatsApp.
 * Gerencia confirma cualquier envío; Base, los suyos.
 */
const confirmSend = async (sendId, { status, errorReason }, actor) => {
  if (!['ENVIADO', 'ENTREGADO', 'ERROR'].includes(status)) {
    throw fail(400, 'INVALID_STATUS', 'Estado no válido.');
  }
  const reason = String(errorReason || '').trim().slice(0, 255);
  if (status === 'ERROR' && !reason) {
    throw fail(400, 'REASON_REQUIRED', 'Indica por qué no se pudo enviar.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'SELECT id, customer_id, status, user_id FROM customer_app_access_sends WHERE id = $1 FOR UPDATE',
      [sendId]
    );
    const send = result.rows[0];
    if (!send) throw fail(404, 'SEND_NOT_FOUND', 'El envío no existe.');
    if (actor?.role_code !== 'GERENTE' && send.user_id !== actor?.id) {
      throw fail(403, 'NOT_YOUR_SEND', 'Solo quien hizo el envío (o Gerencia) puede confirmar su estado.');
    }

    if (send.status !== status) {
      if (!TRANSITIONS[send.status].includes(status)) {
        throw fail(409, 'INVALID_TRANSITION', 'El mensaje ya figura como entregado: no se puede cambiar su estado.');
      }
      const sets = {
        ENVIADO: `sent_at = COALESCE(sent_at, NOW()), delivered_at = NULL, failed_at = NULL, error_reason = NULL`,
        ENTREGADO: `sent_at = COALESCE(sent_at, NOW()), delivered_at = NOW(), failed_at = NULL, error_reason = NULL`,
        ERROR: `sent_at = NULL, delivered_at = NULL, failed_at = NOW(), error_reason = $3`
      }[status];
      const params = status === 'ERROR' ? [sendId, status, reason, actor?.id || null] : [sendId, status, actor?.id || null];
      const confirmedByParam = status === 'ERROR' ? '$4' : '$3';
      await client.query(
        `UPDATE customer_app_access_sends
         SET status = $2, ${sets}, confirmed_by = ${confirmedByParam}, confirmed_at = NOW()
         WHERE id = $1`,
        params
      );
    }

    await client.query('COMMIT');
    return {
      send: await getSend(sendId),
      access: await getAccessSummary(send.customer_id),
      changed: send.status !== status
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Historial y resumen
// ------------------------------------------------------------

const SEND_SEARCH_HAYSTACK_SQL = searchHaystackSql([...customerSearchColumns('u', 'c'), digitsSql('s.phone')]);

/**
 * Historial de envíos. Gerencia ve todos (y puede filtrar por usuario);
 * Base ve solo los que hizo.
 */
const listSends = async (filters = {}, actor) => {
  const { page = 1, limit = 25, search, status, user_id, date_from, date_to, app_status } = filters;
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 25, 1), 200);
  const safePage = Math.max(parseInt(page, 10) || 1, 1);

  const conditions = [`c.status <> 'deleted'`];
  const params = [];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (actor?.role_code !== 'GERENTE') {
    conditions.push(`s.user_id = ${addParam(actor?.id || 0)}`);
  } else if (user_id && /^\d+$/.test(String(user_id))) {
    conditions.push(`s.user_id = ${addParam(parseInt(user_id, 10))}`);
  }
  if (status && SEND_STATUSES.includes(status)) conditions.push(`s.status = ${addParam(status)}`);
  if (app_status && APP_STATUSES.includes(app_status)) conditions.push(`${APP_STATUS_SQL} = ${addParam(app_status)}`);
  if (date_from) conditions.push(`${LIMA_DAY('s.prepared_at')} >= ${addParam(date_from)}::date`);
  if (date_to) conditions.push(`${LIMA_DAY('s.prepared_at')} <= ${addParam(date_to)}::date`);
  conditions.push(...searchConditions(search, addParam, SEND_SEARCH_HAYSTACK_SQL));

  const from = `
    FROM customer_app_access_sends s
    JOIN customers c ON c.id = s.customer_id
    JOIN users u ON u.id = c.user_id
    LEFT JOIN users su ON su.id = s.user_id
    LEFT JOIN users cu ON cu.id = s.confirmed_by
    ${APP_ACCESS_JOINS}
    WHERE ${conditions.join(' AND ')}
  `;

  // El conteo usa solo los filtros (sin LIMIT / OFFSET)
  const countParams = [...params];
  const rowsSql = `
    SELECT
      ${SEND_COLUMNS},
      u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone,
      c.address AS customer_address, c.district AS customer_district,
      ${APP_ACCESS_COLUMNS}
    ${from}
    ORDER BY s.prepared_at DESC, s.id DESC
    LIMIT ${addParam(safeLimit)} OFFSET ${addParam((safePage - 1) * safeLimit)}
  `;
  const [count, rows] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total ${from}`, countParams),
    pool.query(rowsSql, params)
  ]);

  const total = count.rows[0].total;
  return {
    data: rows.rows,
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) }
  };
};

/** Usuarios que hicieron envíos (filtro de Gerencia) */
const listSenders = async () => {
  const result = await pool.query(`
    SELECT s.user_id, u.full_name, MAX(s.user_role) AS role_code, COUNT(*)::int AS sends_count
    FROM customer_app_access_sends s
    JOIN users u ON u.id = s.user_id
    GROUP BY s.user_id, u.full_name
    ORDER BY u.full_name
  `);
  return result.rows;
};

/** Clientes por estado de App + envíos por confirmar (y los del usuario si es Base) */
const getSummary = async (actor) => {
  const statusResult = await pool.query(`
    SELECT ${APP_STATUS_SQL} AS app_status, COUNT(*)::int AS total,
           COUNT(*) FILTER (
             WHERE u.first_login_at IS NULL
               AND aac.last_prepared_at > COALESCE(aas.prepared_at, '-infinity'::timestamptz)
           )::int AS pending
    FROM customers c
    JOIN users u ON u.id = c.user_id
    ${APP_ACCESS_JOINS}
    WHERE c.status <> 'deleted'
    GROUP BY 1
  `);
  const byStatus = Object.fromEntries(APP_STATUSES.map((key) => [key, 0]));
  let pending = 0;
  statusResult.rows.forEach((row) => {
    byStatus[row.app_status] = row.total;
    pending += row.pending;
  });

  const sendsParams = [];
  let sendsWhere = '';
  if (actor?.role_code !== 'GERENTE') {
    sendsParams.push(actor?.id || 0);
    sendsWhere = 'WHERE user_id = $1';
  }
  const sendsResult = await pool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'PREPARADO')::int AS preparado,
      COUNT(*) FILTER (WHERE status = 'ENVIADO')::int AS enviado,
      COUNT(*) FILTER (WHERE status = 'ENTREGADO')::int AS entregado,
      COUNT(*) FILTER (WHERE status = 'ERROR')::int AS error,
      COUNT(*) FILTER (WHERE ${LIMA_DAY('prepared_at')} = (NOW() AT TIME ZONE 'America/Lima')::date)::int AS today
    FROM customer_app_access_sends
    ${sendsWhere}
  `, sendsParams);

  return {
    customers: { ...byStatus, total: Object.values(byStatus).reduce((a, b) => a + b, 0), pending_confirmation: pending },
    sends: { ...sendsResult.rows[0], scope: actor?.role_code === 'GERENTE' ? 'all' : 'mine' }
  };
};

// ------------------------------------------------------------
// Ingreso del cliente a la App
// ------------------------------------------------------------

/**
 * Ingreso (o registro) de un cliente con su contraseña ya validada: guarda su copia
 * cifrada si falta o cambió, para poder enviársela después.
 */
const onCustomerLogin = (userId, plainPassword, source) =>
  passwordVault.captureOnLogin(userId, plainPassword, source);

module.exports = {
  PASSWORD_MODES,
  SEND_STATUSES,
  getSettings,
  updateSettings,
  listTemplates,
  getTemplate,
  validateTemplate,
  createTemplate,
  updateTemplate,
  setDefaultTemplate,
  deleteTemplate,
  getAccessSummary,
  getCustomerAccess,
  listCustomerSends,
  prepareSend,
  confirmSend,
  getSend,
  listSends,
  listSenders,
  getSummary,
  onCustomerLogin
};
