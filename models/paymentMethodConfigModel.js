const pool = require('../config/db');

/**
 * Obtener todas las configuraciones de métodos de pago con sus detalles
 */
const getAll = async () => {
  const query = `
    SELECT
      pmc.id,
      pmc.method_type,
      pmc.is_active,
      pmc.app_enabled,
      pmc.display_order,
      pmc.status,
      pmc.date_time_registration,
      CASE
        WHEN pmc.method_type IN ('YAPE', 'PLIN') THEN (
          SELECT json_build_object(
            'id', mwc.id,
            'phone_number', mwc.phone_number,
            'holder_name', mwc.holder_name,
            'qr_image_path', mwc.qr_image_path
          )
          FROM mobile_wallet_configs mwc
          WHERE mwc.payment_method_config_id = pmc.id
          AND mwc.status = 'active'
          LIMIT 1
        )
        ELSE NULL
      END as wallet_config,
      CASE
        WHEN pmc.method_type = 'TRANSFERENCIA' THEN (
          SELECT COALESCE(json_agg(
            json_build_object(
              'id', ba.id,
              'bank_name', ba.bank_name,
              'account_type', ba.account_type,
              'account_number', ba.account_number,
              'cci_number', ba.cci_number,
              'holder_name', ba.holder_name,
              'holder_dni', ba.holder_dni,
              'display_order', ba.display_order
            ) ORDER BY ba.display_order
          ), '[]'::json)
          FROM bank_accounts ba
          WHERE ba.payment_method_config_id = pmc.id
          AND ba.status = 'active'
        )
        ELSE NULL
      END as bank_accounts
    FROM payment_method_configs pmc
    WHERE pmc.status = 'active'
    ORDER BY pmc.display_order
  `;

  const result = await pool.query(query);
  return result.rows;
};

/**
 * Obtener configuración por tipo de método
 */
const getByType = async (methodType) => {
  const query = `
    SELECT
      pmc.id,
      pmc.method_type,
      pmc.is_active,
      pmc.display_order,
      pmc.status
    FROM payment_method_configs pmc
    WHERE pmc.method_type = $1
    AND pmc.status = 'active'
  `;

  const result = await pool.query(query, [methodType]);
  return result.rows[0] || null;
};

/**
 * Obtener solo los métodos de pago activos (para repartidores)
 */
const getActivePaymentMethods = async () => {
  const query = `
    SELECT
      pmc.id,
      pmc.method_type,
      pmc.display_order,
      CASE
        WHEN pmc.method_type IN ('YAPE', 'PLIN') THEN (
          SELECT json_build_object(
            'phone_number', mwc.phone_number,
            'holder_name', mwc.holder_name,
            'qr_image_path', mwc.qr_image_path
          )
          FROM mobile_wallet_configs mwc
          WHERE mwc.payment_method_config_id = pmc.id
          AND mwc.status = 'active'
          LIMIT 1
        )
        ELSE NULL
      END as wallet_config,
      CASE
        WHEN pmc.method_type = 'TRANSFERENCIA' THEN (
          SELECT COALESCE(json_agg(
            json_build_object(
              'id', ba.id,
              'bank_name', ba.bank_name,
              'account_type', ba.account_type,
              'account_number', ba.account_number,
              'cci_number', ba.cci_number,
              'holder_name', ba.holder_name
            ) ORDER BY ba.display_order
          ), '[]'::json)
          FROM bank_accounts ba
          WHERE ba.payment_method_config_id = pmc.id
          AND ba.status = 'active'
        )
        ELSE NULL
      END as bank_accounts
    FROM payment_method_configs pmc
    WHERE pmc.is_active = true
    AND pmc.status = 'active'
    ORDER BY pmc.display_order
  `;

  const result = await pool.query(query);

  // Incluir siempre EFECTIVO
  const methods = [
    { method_type: 'EFECTIVO', display_order: 0 },
    ...result.rows
  ];

  return methods;
};

/**
 * Activar/Desactivar método de pago
 */
const toggleActive = async (id, isActive, userId) => {
  const query = `
    UPDATE payment_method_configs
    SET is_active = $2,
        user_id_modification = $3,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id, method_type, is_active
  `;

  const result = await pool.query(query, [id, isActive, userId]);
  return result.rows[0] || null;
};

/**
 * Actualizar o crear configuración de billetera móvil (Yape/Plin)
 */
const updateMobileWallet = async (configId, data, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Verificar si ya existe
    const checkQuery = `
      SELECT id FROM mobile_wallet_configs
      WHERE payment_method_config_id = $1
    `;
    const checkResult = await client.query(checkQuery, [configId]);

    let result;

    if (checkResult.rows.length > 0) {
      // Actualizar
      const updateQuery = `
        UPDATE mobile_wallet_configs
        SET phone_number = COALESCE($2, phone_number),
            holder_name = COALESCE($3, holder_name),
            qr_image_path = COALESCE($4, qr_image_path),
            user_id_modification = $5,
            date_time_modification = NOW()
        WHERE payment_method_config_id = $1
        RETURNING id, phone_number, holder_name, qr_image_path
      `;
      result = await client.query(updateQuery, [
        configId,
        data.phone_number,
        data.holder_name,
        data.qr_image_path,
        userId
      ]);
    } else {
      // Crear
      const insertQuery = `
        INSERT INTO mobile_wallet_configs (
          payment_method_config_id, phone_number, holder_name, qr_image_path,
          status, user_id_registration
        )
        VALUES ($1, $2, $3, $4, 'active', $5)
        RETURNING id, phone_number, holder_name, qr_image_path
      `;
      result = await client.query(insertQuery, [
        configId,
        data.phone_number || '',
        data.holder_name || '',
        data.qr_image_path || null,
        userId
      ]);
    }

    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Crear cuenta bancaria
 */
const createBankAccount = async (configId, data, userId) => {
  // Obtener el mayor display_order actual
  const orderQuery = `
    SELECT COALESCE(MAX(display_order), 0) + 1 as next_order
    FROM bank_accounts
    WHERE payment_method_config_id = $1
  `;
  const orderResult = await pool.query(orderQuery, [configId]);
  const nextOrder = orderResult.rows[0].next_order;

  const query = `
    INSERT INTO bank_accounts (
      payment_method_config_id, bank_name, account_type, account_number,
      cci_number, holder_name, holder_dni, display_order,
      status, user_id_registration
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9)
    RETURNING id, bank_name, account_type, account_number, cci_number,
              holder_name, holder_dni, display_order
  `;

  const result = await pool.query(query, [
    configId,
    data.bank_name,
    data.account_type,
    data.account_number,
    data.cci_number || null,
    data.holder_name,
    data.holder_dni || null,
    nextOrder,
    userId
  ]);

  return result.rows[0];
};

/**
 * Actualizar cuenta bancaria
 */
const updateBankAccount = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.bank_name !== undefined) {
    fields.push(`bank_name = $${paramIndex++}`);
    values.push(data.bank_name);
  }
  if (data.account_type !== undefined) {
    fields.push(`account_type = $${paramIndex++}`);
    values.push(data.account_type);
  }
  if (data.account_number !== undefined) {
    fields.push(`account_number = $${paramIndex++}`);
    values.push(data.account_number);
  }
  if (data.cci_number !== undefined) {
    fields.push(`cci_number = $${paramIndex++}`);
    values.push(data.cci_number);
  }
  if (data.holder_name !== undefined) {
    fields.push(`holder_name = $${paramIndex++}`);
    values.push(data.holder_name);
  }
  if (data.holder_dni !== undefined) {
    fields.push(`holder_dni = $${paramIndex++}`);
    values.push(data.holder_dni);
  }
  if (data.display_order !== undefined) {
    fields.push(`display_order = $${paramIndex++}`);
    values.push(data.display_order);
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE bank_accounts
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex} AND status = 'active'
    RETURNING id, bank_name, account_type, account_number, cci_number,
              holder_name, holder_dni, display_order
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Eliminar cuenta bancaria (soft delete)
 */
const deleteBankAccount = async (id, userId) => {
  const query = `
    UPDATE bank_accounts
    SET status = 'inactive',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE id = $1
    RETURNING id
  `;

  const result = await pool.query(query, [id, userId]);
  return result.rows[0] || null;
};

/**
 * Obtener cuenta bancaria por ID
 */
const getBankAccountById = async (id) => {
  const query = `
    SELECT id, payment_method_config_id, bank_name, account_type,
           account_number, cci_number, holder_name, holder_dni, display_order
    FROM bank_accounts
    WHERE id = $1 AND status = 'active'
  `;

  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

module.exports = {
  getAll,
  getByType,
  getActivePaymentMethods,
  toggleActive,
  updateMobileWallet,
  createBankAccount,
  updateBankAccount,
  deleteBankAccount,
  getBankAccountById
};
