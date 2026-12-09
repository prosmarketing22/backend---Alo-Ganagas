const pool = require('../config/db');
const customerHistoryModel = require('./customerHistoryModel');
const { searchHaystackSql, customerSearchColumns, searchConditions } = require('../utils/textSearch');

// ============================================================
// AJUSTE MANUAL DE PRECIOS ESPECIALES POR GRUPOS (solo Gerencia)
//
// Un "proceso" reúne la cartera de clientes en un orden fijo y la divide
// en grupos (lotes) del tamaño que elija Gerencia. Cada cliente queda
// PENDIENTE hasta que sus precios se guardan correctamente; recién ahí pasa
// a ACTUALIZADO. El avance vive en la base de datos: se puede salir, cerrar
// sesión o cambiar el tamaño del grupo sin perder nada.
//
// Reglas:
//  - Solo se escriben special_prices.price (y su estado activo). Nunca el
//    precio regular del producto ni los puntos.
//  - Cada precio se guarda individualmente: solo los que cambian.
//  - Control de concurrencia: cada precio viaja con el valor que vio Gerencia;
//    si en la base ya es otro (alguien lo cambió), ese cliente no se guarda.
//  - Un cliente ACTUALIZADO no se vuelve a modificar sin confirmación expresa.
//  - Cada cambio queda en el historial del proceso y en el del cliente.
// ============================================================

const SCOPES = ['TODOS', 'CON_PRECIO'];
const SORTS = {
  NOMBRE: 'u.full_name, c.id',
  DIRECCION: 'c.district NULLS LAST, c.address NULLS LAST, u.full_name, c.id',
  REGISTRO: 'c.date_time_registration NULLS LAST, c.id'
};
const STATUSES = ['PENDIENTE', 'ACTUALIZADO'];
const CUSTOMER_TYPES = ['PERSONA_NATURAL', 'NEGOCIO'];
const MIN_GROUP = 10;
const MAX_GROUP = 5000;
const MAX_PRICE = 10000;
const MAX_CUSTOMERS_PER_SAVE = 200;
const MAX_EXPORT = 20000;

const httpError = (status, message, extra = {}) => {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
};

const round2 = (value) => Math.round(value * 100) / 100;
const toPrice = (value) => (value === null || value === undefined ? null : round2(Number(value)));
const money = (value) => `S/ ${Number(value).toFixed(2)}`;

const parsePositiveInt = (value, label) => {
  const number = parseInt(value, 10);
  if (!Number.isInteger(number) || number <= 0) throw httpError(400, `${label} inválido`);
  return number;
};

// Condición de cliente con precio especial activo (alcance "CON_PRECIO")
const HAS_SPECIAL_PRICE_SQL = `EXISTS (
  SELECT 1 FROM special_prices spx JOIN products px ON px.id = spx.product_id
  WHERE spx.customer_id = c.id AND spx.status = 'active' AND px.status = 'active'
)`;

const CUSTOMER_HAYSTACK_SQL = searchHaystackSql(customerSearchColumns('u', 'c'));

/**
 * Clientes del proceso numerados 1..N en el orden fijado al iniciarlo.
 * Solo cuentan los clientes activos: si uno se inactiva sale de los totales.
 * $1 = campaign_id
 */
const RANKED_CTE = `
  ranked AS (
    SELECT cc.customer_id, cc.status, cc.without_changes, cc.updated_at, cc.updated_by,
      ROW_NUMBER() OVER (ORDER BY cc.position, cc.customer_id)::int AS rn
    FROM special_price_campaign_customers cc
    JOIN customers c ON c.id = cc.customer_id
    WHERE cc.campaign_id = $1 AND c.status = 'active'
  )
`;

const ensureSchema = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS special_price_campaigns (
      id SERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      group_size INTEGER NOT NULL CHECK (group_size BETWEEN ${MIN_GROUP} AND ${MAX_GROUP}),
      current_group INTEGER NOT NULL DEFAULT 1 CHECK (current_group >= 1),
      scope VARCHAR(12) NOT NULL DEFAULT 'TODOS' CHECK (scope IN ('TODOS', 'CON_PRECIO')),
      sort_order VARCHAR(12) NOT NULL DEFAULT 'NOMBRE' CHECK (sort_order IN ('NOMBRE', 'DIRECCION', 'REGISTRO')),
      status VARCHAR(12) NOT NULL DEFAULT 'ACTIVO' CHECK (status IN ('ACTIVO', 'FINALIZADO')),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ,
      finished_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      final_total INTEGER,
      final_updated INTEGER
    )
  `);
  // Un solo proceso en curso a la vez
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_spc_single_active ON special_price_campaigns ((status)) WHERE status = 'ACTIVO'`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS special_price_campaign_customers (
      campaign_id INTEGER NOT NULL REFERENCES special_price_campaigns(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'PENDIENTE' CHECK (status IN ('PENDIENTE', 'ACTUALIZADO')),
      without_changes BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY (campaign_id, customer_id)
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_spcc_position ON special_price_campaign_customers (campaign_id, position)');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS special_price_campaign_changes (
      id SERIAL PRIMARY KEY,
      campaign_id INTEGER NOT NULL REFERENCES special_price_campaigns(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      special_price_id INTEGER REFERENCES special_prices(id) ON DELETE SET NULL,
      action VARCHAR(12) NOT NULL CHECK (action IN ('CREADO', 'MODIFICADO', 'RESTAURADO')),
      previous_price NUMERIC(10,2),
      new_price NUMERIC(10,2),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_spcch_campaign ON special_price_campaign_changes (campaign_id, created_at DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_spcch_customer ON special_price_campaign_changes (campaign_id, customer_id, product_id)');
};

// ------------------------------------------------------------
// Lectura del estado
// ------------------------------------------------------------

/** Productos que se pueden editar (columnas de la tabla) */
const getProducts = async (db = pool) => {
  const result = await db.query(`
    SELECT p.id, p.name, p.product_type, p.sale_price AS regular_price
    FROM products p
    WHERE p.status = 'active'
    ORDER BY CASE p.product_type WHEN 'BALON_GAS' THEN 1 WHEN 'BIDON_AGUA' THEN 2 ELSE 3 END, p.name, p.id
  `);
  return result.rows.map((row) => ({ ...row, regular_price: toPrice(row.regular_price) }));
};

const getCampaign = async (db, campaignId, { lock = false } = {}) => {
  const result = await db.query(
    `SELECT * FROM special_price_campaigns WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [campaignId]
  );
  if (!result.rows[0]) throw httpError(404, 'Proceso de ajuste no encontrado');
  return result.rows[0];
};

const requireActive = (campaign) => {
  if (campaign.status !== 'ACTIVO') throw httpError(409, 'Este proceso de ajuste ya fue cerrado');
  return campaign;
};

/**
 * Incorpora al final del proceso a los clientes activos que aún no están
 * (clientes nuevos, o que recién tienen precio especial si el alcance lo pide).
 */
const syncCustomers = async (db, campaign) => {
  const conditions = ['c.status = \'active\'', `NOT EXISTS (
    SELECT 1 FROM special_price_campaign_customers x WHERE x.campaign_id = $1 AND x.customer_id = c.id
  )`];
  if (campaign.scope === 'CON_PRECIO') conditions.push(HAS_SPECIAL_PRICE_SQL);
  const result = await db.query(`
    INSERT INTO special_price_campaign_customers (campaign_id, customer_id, position)
    SELECT $1, c.id,
      (SELECT COALESCE(MAX(position), 0) FROM special_price_campaign_customers WHERE campaign_id = $1)
        + ROW_NUMBER() OVER (ORDER BY ${SORTS[campaign.sort_order] || SORTS.NOMBRE})
    FROM customers c
    JOIN users u ON u.id = c.user_id
    WHERE ${conditions.join(' AND ')}
    ON CONFLICT DO NOTHING
  `, [campaign.id]);
  return result.rowCount;
};

/** Totales, grupos y grupo actual del proceso */
const buildState = async (db, campaign) => {
  const size = campaign.group_size;
  const [stats, groups, changes] = await Promise.all([
    db.query(`
      WITH ${RANKED_CTE}
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'ACTUALIZADO')::int AS updated,
        COUNT(*) FILTER (WHERE status = 'ACTUALIZADO' AND without_changes)::int AS without_changes
      FROM ranked
    `, [campaign.id]),
    db.query(`
      WITH ${RANKED_CTE}
      SELECT ((rn - 1) / $2) + 1 AS number, MIN(rn)::int AS "from", MAX(rn)::int AS "to",
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'ACTUALIZADO')::int AS updated
      FROM ranked
      GROUP BY 1
      ORDER BY 1
    `, [campaign.id, size]),
    db.query(`
      SELECT COUNT(*) FILTER (WHERE action <> 'RESTAURADO')::int AS prices_changed
      FROM special_price_campaign_changes WHERE campaign_id = $1
    `, [campaign.id])
  ]);

  const { total, updated, without_changes: withoutChanges } = stats.rows[0];
  const groupList = groups.rows.map((g) => ({ ...g, number: Number(g.number), pending: g.total - g.updated }));
  const currentNumber = Math.min(Math.max(campaign.current_group, 1), Math.max(groupList.length, 1));
  const current = groupList.find((g) => g.number === currentNumber) || {
    number: 1, from: 0, to: 0, total: 0, updated: 0, pending: 0
  };

  return {
    campaign: { ...campaign, current_group: currentNumber },
    stats: {
      total,
      updated,
      pending: total - updated,
      without_changes: withoutChanges,
      percent: total > 0 ? Math.round((updated / total) * 1000) / 10 : 0,
      prices_changed: changes.rows[0].prices_changed,
      groups_total: groupList.length
    },
    groups: groupList,
    group: current
  };
};

const getRecent = async () => {
  const result = await pool.query(`
    SELECT sc.id, sc.name, sc.group_size, sc.scope, sc.created_at, sc.finished_at,
      sc.final_total, sc.final_updated, u.full_name AS user_name, fu.full_name AS finished_by_name,
      (SELECT COUNT(*) FROM special_price_campaign_changes ch
       WHERE ch.campaign_id = sc.id AND ch.action <> 'RESTAURADO')::int AS prices_changed
    FROM special_price_campaigns sc
    LEFT JOIN users u ON u.id = sc.user_id
    LEFT JOIN users fu ON fu.id = sc.finished_by
    WHERE sc.status = 'FINALIZADO'
    ORDER BY sc.finished_at DESC NULLS LAST, sc.id DESC
    LIMIT 5
  `);
  return result.rows;
};

/**
 * Proceso en curso (si hay) con su avance. Antes de responder suma a los
 * clientes nuevos para que el total siempre refleje la cartera actual.
 */
const getActive = async () => {
  const products = await getProducts();
  const active = await pool.query(`
    SELECT sc.*, u.full_name AS user_name
    FROM special_price_campaigns sc
    LEFT JOIN users u ON u.id = sc.user_id
    WHERE sc.status = 'ACTIVO'
    LIMIT 1
  `);
  if (!active.rows[0]) {
    // Clientes que entrarían al iniciar, según el alcance elegido
    const [available, recent] = await Promise.all([
      pool.query(`
        SELECT COUNT(*)::int AS todos, COUNT(*) FILTER (WHERE ${HAS_SPECIAL_PRICE_SQL})::int AS con_precio
        FROM customers c WHERE c.status = 'active'
      `),
      getRecent()
    ]);
    return { campaign: null, products, recent, available: available.rows[0] };
  }
  await syncCustomers(pool, active.rows[0]);
  return { ...(await buildState(pool, active.rows[0])), products };
};

const getStateById = async (campaignId) => {
  const campaign = await getCampaign(pool, campaignId);
  const user = campaign.user_id
    ? await pool.query('SELECT full_name FROM users WHERE id = $1', [campaign.user_id])
    : null;
  return {
    ...(await buildState(pool, { ...campaign, user_name: user?.rows[0]?.full_name || null })),
    products: await getProducts()
  };
};

// ------------------------------------------------------------
// Inicio, configuración y cierre del proceso
// ------------------------------------------------------------

const normalizeGroupSize = (value) => {
  const size = parseInt(value, 10);
  if (!Number.isInteger(size) || size < MIN_GROUP || size > MAX_GROUP) {
    throw httpError(400, `El tamaño del grupo debe estar entre ${MIN_GROUP} y ${MAX_GROUP.toLocaleString('en-US')} clientes`);
  }
  return size;
};

const defaultName = () => {
  const label = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', month: 'long', year: 'numeric' }).format(new Date());
  return `Ajuste de precios especiales · ${label}`;
};

const start = async (input = {}, actor) => {
  const groupSize = normalizeGroupSize(input.group_size);
  const scope = String(input.scope || 'TODOS').toUpperCase();
  const sortOrder = String(input.sort_order || 'NOMBRE').toUpperCase();
  if (!SCOPES.includes(scope)) throw httpError(400, 'Indica qué clientes entran al proceso');
  if (!SORTS[sortOrder]) throw httpError(400, 'Orden de clientes inválido');
  const name = (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : defaultName()).slice(0, 120);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query(`SELECT id FROM special_price_campaigns WHERE status = 'ACTIVO' FOR UPDATE`);
    if (exists.rows[0]) throw httpError(409, 'Ya hay un proceso de ajuste en curso. Continúa con él o ciérralo primero.');

    const inserted = await client.query(`
      INSERT INTO special_price_campaigns (name, group_size, scope, sort_order, user_id)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [name, groupSize, scope, sortOrder, actor?.id || null]);
    const campaign = inserted.rows[0];

    const added = await syncCustomers(client, campaign);
    if (added === 0) {
      throw httpError(400, scope === 'CON_PRECIO'
        ? 'No hay clientes activos con precios especiales para incluir'
        : 'No hay clientes activos para incluir');
    }
    await client.query('COMMIT');
    return getStateById(campaign.id);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') throw httpError(409, 'Ya hay un proceso de ajuste en curso');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Cambia el tamaño del grupo, el grupo actual o el nombre. Al cambiar el
 * tamaño se mantiene a la vista el primer cliente del grupo en que se estaba.
 */
const update = async (campaignId, input = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const campaign = requireActive(await getCampaign(client, campaignId, { lock: true }));
    let groupSize = campaign.group_size;
    let currentGroup = campaign.current_group;
    let name = campaign.name;

    if (input.group_size !== undefined) {
      const nextSize = normalizeGroupSize(input.group_size);
      const firstRow = (campaign.current_group - 1) * campaign.group_size + 1;
      currentGroup = Math.floor((firstRow - 1) / nextSize) + 1;
      groupSize = nextSize;
    }
    if (input.current_group !== undefined) currentGroup = parsePositiveInt(input.current_group, 'Grupo');
    if (typeof input.name === 'string' && input.name.trim()) name = input.name.trim().slice(0, 120);

    const total = await client.query(`WITH ${RANKED_CTE} SELECT COUNT(*)::int AS total FROM ranked`, [campaignId]);
    const groups = Math.max(Math.ceil(total.rows[0].total / groupSize), 1);
    currentGroup = Math.min(currentGroup, groups);

    await client.query(`
      UPDATE special_price_campaigns
      SET group_size = $2, current_group = $3, name = $4, updated_at = NOW()
      WHERE id = $1
    `, [campaignId, groupSize, currentGroup, name]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return getStateById(campaignId);
};

const finish = async (campaignId, actor) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const campaign = requireActive(await getCampaign(client, campaignId, { lock: true }));
    const state = await buildState(client, campaign);
    await client.query(`
      UPDATE special_price_campaigns
      SET status = 'FINALIZADO', finished_at = NOW(), finished_by = $2,
        final_total = $3, final_updated = $4, updated_at = NOW()
      WHERE id = $1
    `, [campaignId, actor?.id || null, state.stats.total, state.stats.updated]);
    await client.query('COMMIT');
    return state.stats;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Clientes del proceso (grupo actual, pendientes, actualizados)
// ------------------------------------------------------------

/**
 * @param {object} query { group, status, search, customer_type, page, limit, all }
 */
const listCustomers = async (campaignId, query = {}) => {
  const campaign = await getCampaign(pool, campaignId);
  const params = [campaignId];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  const conditions = [];

  if (query.group !== undefined && query.group !== '') {
    const group = parsePositiveInt(query.group, 'Grupo');
    const from = (group - 1) * campaign.group_size + 1;
    conditions.push(`r.rn BETWEEN ${addParam(from)} AND ${addParam(from + campaign.group_size - 1)}`);
  }
  const status = String(query.status || '').toUpperCase();
  if (STATUSES.includes(status)) conditions.push(`r.status = ${addParam(status)}`);
  const customerType = String(query.customer_type || '').toUpperCase();
  if (CUSTOMER_TYPES.includes(customerType)) conditions.push(`c.customer_type = ${addParam(customerType)}`);
  conditions.push(...searchConditions(query.search, addParam, CUSTOMER_HAYSTACK_SQL));

  const exportAll = query.all === '1' || query.all === 'true' || query.all === true;
  const limit = exportAll ? MAX_EXPORT : Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);
  const page = exportAll ? 1 : Math.max(parseInt(query.page, 10) || 1, 1);
  const sizeParam = addParam(campaign.group_size);
  const limitParam = addParam(limit);
  const offsetParam = addParam((page - 1) * limit);

  const result = await pool.query(`
    WITH ${RANKED_CTE}
    SELECT r.rn AS row_number, ((r.rn - 1) / ${sizeParam}::int) + 1 AS group_number,
      r.customer_id, r.status, r.without_changes, r.updated_at, uu.full_name AS updated_by_name,
      u.full_name, u.phone, c.dni, c.customer_type, c.address, c.district,
      COALESCE((
        SELECT json_object_agg(sp.product_id, sp.price)
        FROM special_prices sp JOIN products p ON p.id = sp.product_id
        WHERE sp.customer_id = c.id AND sp.status = 'active' AND p.status = 'active'
      ), '{}'::json) AS prices,
      COALESCE((
        SELECT json_object_agg(o.product_id, o.previous_price)
        FROM (
          SELECT DISTINCT ON (ch.product_id) ch.product_id, ch.previous_price
          FROM special_price_campaign_changes ch
          WHERE ch.campaign_id = $1 AND ch.customer_id = c.id
          ORDER BY ch.product_id, ch.id
        ) o
      ), '{}'::json) AS originals,
      COUNT(*) OVER()::int AS total_count
    FROM ranked r
    JOIN customers c ON c.id = r.customer_id
    JOIN users u ON u.id = c.user_id
    LEFT JOIN users uu ON uu.id = r.updated_by
    ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY r.rn
    LIMIT ${limitParam} OFFSET ${offsetParam}
  `, params);

  const total = result.rows[0]?.total_count || 0;
  const rows = result.rows.map(({ total_count: _ignored, prices, originals, ...row }) => ({
    ...row,
    group_number: Number(row.group_number),
    prices: Object.fromEntries(Object.entries(prices || {}).map(([id, price]) => [id, toPrice(price)])),
    // Precio que tenía cada producto antes de este proceso (null = no tenía precio especial)
    originals: Object.fromEntries(Object.entries(originals || {}).map(([id, price]) => [id, toPrice(price)]))
  }));

  return {
    data: rows,
    pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) }
  };
};

// ------------------------------------------------------------
// Guardado por cliente
// ------------------------------------------------------------

const describe = (price) => (price === null ? 'Precio regular' : money(price));

const logCustomerHistory = (db, customerId, changes, actor, notes) => customerHistoryModel.log(db, {
  customerId,
  action: customerHistoryModel.ACTIONS.PRECIO_ESPECIAL,
  changes: changes.map((change) => ({
    field: 'special_price',
    label: `Precio especial · ${change.product_name}`,
    from: describe(change.previous_price),
    to: describe(change.new_price)
  })),
  actor,
  source: customerHistoryModel.SOURCES.CLIENTES,
  notes
});

/** Normaliza lo que envía la pantalla para un cliente */
const normalizeEntry = (entry) => {
  const customerId = parseInt(entry?.customer_id, 10);
  if (!Number.isInteger(customerId) || customerId <= 0) throw httpError(400, 'Cliente inválido');
  const seen = new Set();
  const prices = (Array.isArray(entry.prices) ? entry.prices : []).map((item) => {
    const productId = parseInt(item?.product_id, 10);
    if (!Number.isInteger(productId) || productId <= 0) throw httpError(400, 'Producto inválido');
    if (seen.has(productId)) throw httpError(400, 'Producto repetido');
    seen.add(productId);
    const price = round2(Number(item.price));
    if (!Number.isFinite(price) || price <= 0) throw httpError(400, 'Cada precio especial debe ser mayor a S/ 0.00');
    if (price > MAX_PRICE) throw httpError(400, `El precio no puede superar S/ ${MAX_PRICE.toLocaleString('en-US')}`);
    const expected = item.expected_price === null || item.expected_price === undefined || item.expected_price === ''
      ? null
      : round2(Number(item.expected_price));
    if (expected !== null && !Number.isFinite(expected)) throw httpError(400, 'Precio de referencia inválido');
    return { productId, price, expected };
  });
  return {
    customerId,
    prices,
    confirmWithoutChanges: entry.confirm_without_changes === true,
    allowResave: entry.allow_resave === true
  };
};

/**
 * Guarda los precios de UN cliente en su propia transacción: o se guarda
 * todo lo de ese cliente y queda ACTUALIZADO, o no se guarda nada.
 */
const saveCustomer = async (campaignId, entry, actor) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // FOR SHARE: varios guardados a la vez, pero nadie cierra el proceso a mitad
    const campaign = await client.query('SELECT status FROM special_price_campaigns WHERE id = $1 FOR SHARE', [campaignId]);
    if (!campaign.rows[0]) throw httpError(404, 'Proceso de ajuste no encontrado');
    requireActive(campaign.rows[0]);

    const member = await client.query(`
      SELECT cc.status, cc.updated_at, uu.full_name AS updated_by_name, cu.full_name AS customer_name, c.status AS customer_status
      FROM special_price_campaign_customers cc
      JOIN customers c ON c.id = cc.customer_id
      JOIN users cu ON cu.id = c.user_id
      LEFT JOIN users uu ON uu.id = cc.updated_by
      WHERE cc.campaign_id = $1 AND cc.customer_id = $2
      FOR UPDATE OF cc
    `, [campaignId, entry.customerId]);
    const row = member.rows[0];
    if (!row || row.customer_status !== 'active') throw httpError(404, 'El cliente no forma parte de este proceso');
    if (row.status === 'ACTUALIZADO' && !entry.allowResave) {
      throw httpError(409, `Ya fue actualizado${row.updated_by_name ? ` por ${row.updated_by_name}` : ''}. Recarga para ver sus precios guardados.`, { code: 'ALREADY_UPDATED' });
    }

    const changes = [];
    for (const item of entry.prices) {
      const product = await client.query(`SELECT name, status FROM products WHERE id = $1`, [item.productId]);
      if (!product.rows[0] || product.rows[0].status !== 'active') throw httpError(400, 'Uno de los productos ya no está activo');
      const productName = product.rows[0].name;

      const current = await client.query(`
        SELECT id, price, status FROM special_prices
        WHERE customer_id = $1 AND product_id = $2
        FOR UPDATE
      `, [entry.customerId, item.productId]);
      const existing = current.rows[0] || null;
      const currentPrice = existing && existing.status === 'active' ? toPrice(existing.price) : null;

      // Control de concurrencia: el precio debe seguir siendo el que vio Gerencia
      if (currentPrice !== item.expected) {
        throw httpError(409, `El precio de ${productName} cambió mientras editabas (ahora ${describe(currentPrice)}). Recarga y vuelve a intentarlo.`, { code: 'PRICE_CHANGED' });
      }
      if (currentPrice === item.price) continue;

      let specialPriceId;
      if (existing) {
        // Reactivar un precio inactivo empieza sin puntos especiales (usa los regulares)
        const updated = await client.query(`
          UPDATE special_prices
          SET price = $2,
            special_points = CASE WHEN status = 'active' THEN special_points ELSE NULL END,
            status = 'active', user_id_modification = $3, date_time_modification = NOW()
          WHERE id = $1
          RETURNING id
        `, [existing.id, item.price, actor?.id || null]);
        specialPriceId = updated.rows[0].id;
      } else {
        const inserted = await client.query(`
          INSERT INTO special_prices (customer_id, product_id, price, special_points, status, user_id_registration)
          VALUES ($1, $2, $3, NULL, 'active', $4)
          RETURNING id
        `, [entry.customerId, item.productId, item.price, actor?.id || null]);
        specialPriceId = inserted.rows[0].id;
      }

      changes.push({
        product_id: item.productId,
        product_name: productName,
        special_price_id: specialPriceId,
        action: currentPrice === null ? 'CREADO' : 'MODIFICADO',
        previous_price: currentPrice,
        new_price: item.price
      });
    }

    if (changes.length === 0 && !entry.confirmWithoutChanges) {
      throw httpError(400, 'No hay cambios de precio para guardar', { code: 'NO_CHANGES' });
    }

    for (const change of changes) {
      await client.query(`
        INSERT INTO special_price_campaign_changes (
          campaign_id, customer_id, product_id, special_price_id, action, previous_price, new_price, user_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [campaignId, entry.customerId, change.product_id, change.special_price_id, change.action,
        change.previous_price, change.new_price, actor?.id || null]);
    }
    if (changes.length > 0) {
      await logCustomerHistory(client, entry.customerId, changes, actor, `Ajuste manual de precios especiales · proceso #${campaignId}`);
    }

    // Si ya estaba actualizado y ahora solo se confirma, conserva su marca anterior
    const withoutChanges = changes.length === 0 && row.status !== 'ACTUALIZADO';
    await client.query(`
      UPDATE special_price_campaign_customers
      SET status = 'ACTUALIZADO',
        without_changes = CASE WHEN $3 THEN TRUE WHEN $4 THEN FALSE ELSE without_changes END,
        updated_at = NOW(), updated_by = $5
      WHERE campaign_id = $1 AND customer_id = $2
    `, [campaignId, entry.customerId, withoutChanges, changes.length > 0, actor?.id || null]);

    await client.query('COMMIT');
    return { customer_id: entry.customerId, ok: true, changed: changes.length, without_changes: changes.length === 0 };
  } catch (error) {
    await client.query('ROLLBACK');
    // Otro usuario creó el mismo precio especial al mismo tiempo
    if (error.code === '23505') {
      return { customer_id: entry.customerId, ok: false, error: 'Otro usuario guardó este cliente al mismo tiempo. Recarga y vuelve a intentarlo.', code: 'PRICE_CHANGED' };
    }
    if (!error.status) throw error;
    return { customer_id: entry.customerId, ok: false, error: error.message, code: error.code || null };
  } finally {
    client.release();
  }
};

/**
 * Guarda uno o varios clientes. Cada cliente es independiente: si uno falla
 * (precio cambiado, datos inválidos) los demás igual se guardan.
 */
const save = async (campaignId, input = {}, actor) => {
  const entries = Array.isArray(input.customers) ? input.customers : [];
  if (entries.length === 0) throw httpError(400, 'No hay clientes para guardar');
  if (entries.length > MAX_CUSTOMERS_PER_SAVE) throw httpError(400, `Guarda como máximo ${MAX_CUSTOMERS_PER_SAVE} clientes por vez`);

  const results = [];
  const seen = new Set();
  for (const raw of entries) {
    let entry;
    try {
      entry = normalizeEntry(raw);
      if (seen.has(entry.customerId)) throw httpError(400, 'Cliente repetido');
      seen.add(entry.customerId);
    } catch (error) {
      results.push({ customer_id: parseInt(raw?.customer_id, 10) || null, ok: false, error: error.message });
      continue;
    }
    results.push(await saveCustomer(campaignId, entry, actor));
  }
  return results;
};

/**
 * Deshace lo guardado en este proceso para un cliente: cada precio vuelve al
 * valor que tenía antes del proceso, solo si sigue con el último valor que
 * dejó el proceso (si alguien lo cambió después, se respeta). El cliente
 * vuelve a PENDIENTE.
 */
const restoreCustomer = async (campaignId, customerId, actor) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const campaign = await client.query('SELECT status FROM special_price_campaigns WHERE id = $1 FOR SHARE', [campaignId]);
    if (!campaign.rows[0]) throw httpError(404, 'Proceso de ajuste no encontrado');
    requireActive(campaign.rows[0]);

    const member = await client.query(`
      SELECT status FROM special_price_campaign_customers
      WHERE campaign_id = $1 AND customer_id = $2
      FOR UPDATE
    `, [campaignId, customerId]);
    if (!member.rows[0]) throw httpError(404, 'El cliente no forma parte de este proceso');
    if (member.rows[0].status !== 'ACTUALIZADO') throw httpError(400, 'Este cliente todavía está pendiente');

    // Por producto: valor original (primer cambio) y último valor que dejó el proceso
    const history = await client.query(`
      SELECT DISTINCT ON (ch.product_id) ch.product_id, p.name AS product_name,
        FIRST_VALUE(ch.previous_price) OVER (PARTITION BY ch.product_id ORDER BY ch.id) AS original_price,
        LAST_VALUE(ch.new_price) OVER (PARTITION BY ch.product_id ORDER BY ch.id
          ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS last_price
      FROM special_price_campaign_changes ch
      JOIN products p ON p.id = ch.product_id
      WHERE ch.campaign_id = $1 AND ch.customer_id = $2
      ORDER BY ch.product_id, ch.id
    `, [campaignId, customerId]);

    const restored = [];
    const conflicts = [];
    for (const item of history.rows) {
      const original = toPrice(item.original_price);
      const last = toPrice(item.last_price);
      if (original === last) continue;

      const current = await client.query(`
        SELECT id, price, status FROM special_prices WHERE customer_id = $1 AND product_id = $2 FOR UPDATE
      `, [customerId, item.product_id]);
      const existing = current.rows[0] || null;
      const currentPrice = existing && existing.status === 'active' ? toPrice(existing.price) : null;
      if (currentPrice !== last) {
        conflicts.push(item.product_name);
        continue;
      }

      if (original === null) {
        // No tenía precio especial antes del proceso: vuelve al precio regular
        await client.query(`
          UPDATE special_prices SET status = 'inactive', user_id_modification = $2, date_time_modification = NOW()
          WHERE id = $1
        `, [existing.id, actor?.id || null]);
      } else {
        await client.query(`
          UPDATE special_prices SET price = $2, status = 'active', user_id_modification = $3, date_time_modification = NOW()
          WHERE id = $1
        `, [existing.id, original, actor?.id || null]);
      }
      await client.query(`
        INSERT INTO special_price_campaign_changes (
          campaign_id, customer_id, product_id, special_price_id, action, previous_price, new_price, user_id
        ) VALUES ($1, $2, $3, $4, 'RESTAURADO', $5, $6, $7)
      `, [campaignId, customerId, item.product_id, existing.id, last, original, actor?.id || null]);
      restored.push({ product_name: item.product_name, previous_price: last, new_price: original });
    }

    if (restored.length > 0) {
      await logCustomerHistory(client, customerId, restored, actor, `Se deshizo el ajuste manual · proceso #${campaignId}`);
    }
    await client.query(`
      UPDATE special_price_campaign_customers
      SET status = 'PENDIENTE', without_changes = FALSE, updated_at = NULL, updated_by = NULL
      WHERE campaign_id = $1 AND customer_id = $2
    `, [campaignId, customerId]);

    await client.query('COMMIT');
    return { restored: restored.length, conflicts };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

// ------------------------------------------------------------
// Historial de ajustes del proceso
// ------------------------------------------------------------

const listChanges = async (campaignId, query = {}) => {
  await getCampaign(pool, campaignId);
  const params = [campaignId];
  const addParam = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  const conditions = ['ch.campaign_id = $1'];
  if (query.product_id) conditions.push(`ch.product_id = ${addParam(parsePositiveInt(query.product_id, 'Producto'))}`);
  const action = String(query.action || '').toUpperCase();
  if (['CREADO', 'MODIFICADO', 'RESTAURADO'].includes(action)) conditions.push(`ch.action = ${addParam(action)}`);
  conditions.push(...searchConditions(query.search, addParam, CUSTOMER_HAYSTACK_SQL));

  const exportAll = query.all === '1' || query.all === 'true';
  const limit = exportAll ? MAX_EXPORT : Math.min(Math.max(parseInt(query.limit, 10) || 25, 1), 200);
  const page = exportAll ? 1 : Math.max(parseInt(query.page, 10) || 1, 1);

  const result = await pool.query(`
    SELECT ch.id, ch.customer_id, ch.product_id, ch.action, ch.previous_price, ch.new_price, ch.created_at,
      u.full_name AS customer_name, c.address, c.district, c.customer_type,
      p.name AS product_name, au.full_name AS user_name,
      COUNT(*) OVER()::int AS total_count
    FROM special_price_campaign_changes ch
    JOIN customers c ON c.id = ch.customer_id
    JOIN users u ON u.id = c.user_id
    JOIN products p ON p.id = ch.product_id
    LEFT JOIN users au ON au.id = ch.user_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY ch.created_at DESC, ch.id DESC
    LIMIT ${addParam(limit)} OFFSET ${addParam((page - 1) * limit)}
  `, params);

  const total = result.rows[0]?.total_count || 0;
  return {
    data: result.rows.map(({ total_count: _ignored, ...row }) => ({
      ...row,
      previous_price: toPrice(row.previous_price),
      new_price: toPrice(row.new_price)
    })),
    pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) }
  };
};

module.exports = {
  ensureSchema,
  getActive,
  getStateById,
  start,
  update,
  finish,
  listCustomers,
  save,
  restoreCustomer,
  listChanges,
  MIN_GROUP,
  MAX_GROUP
};
