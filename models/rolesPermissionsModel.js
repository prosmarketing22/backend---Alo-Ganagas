const pool = require('../config/db');

/**
 * Obtener todos los permisos de un rol
 */
const getByRoleId = async (roleId) => {
  const query = `
    SELECT
      rp.id,
      rp.role_id,
      rp.permission_id,
      rp.can_create,
      rp.can_read,
      rp.can_update,
      rp.can_delete,
      rp.status,
      p.module,
      p.name AS permission_name,
      p.code AS permission_code,
      p.description AS permission_description
    FROM roles_permissions rp
    JOIN permissions p ON rp.permission_id = p.id
    WHERE rp.role_id = $1 AND rp.status = 'active'
    ORDER BY p.module ASC, p.name ASC
  `;
  const result = await pool.query(query, [roleId]);
  return result.rows;
};

/**
 * Obtener permisos de un rol agrupados por módulo
 */
const getByRoleIdGrouped = async (roleId) => {
  const permissions = await getByRoleId(roleId);

  // Agrupar por módulo
  const grouped = {};
  permissions.forEach(perm => {
    if (!grouped[perm.module]) {
      grouped[perm.module] = [];
    }
    grouped[perm.module].push(perm);
  });

  return grouped;
};

/**
 * Obtener asignación específica
 */
const getById = async (id) => {
  const query = `
    SELECT
      rp.id,
      rp.role_id,
      rp.permission_id,
      rp.can_create,
      rp.can_read,
      rp.can_update,
      rp.can_delete,
      rp.status,
      rp.user_id_registration,
      rp.date_time_registration,
      r.name AS role_name,
      r.code AS role_code,
      p.module,
      p.name AS permission_name,
      p.code AS permission_code
    FROM roles_permissions rp
    JOIN roles r ON rp.role_id = r.id
    JOIN permissions p ON rp.permission_id = p.id
    WHERE rp.id = $1
  `;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

/**
 * Verificar si ya existe la asignación
 */
const exists = async (roleId, permissionId) => {
  const query = `
    SELECT id FROM roles_permissions
    WHERE role_id = $1 AND permission_id = $2
  `;
  const result = await pool.query(query, [roleId, permissionId]);
  return result.rows[0] || null;
};

/**
 * Asignar un permiso a un rol
 */
const assign = async (data, userId) => {
  const query = `
    INSERT INTO roles_permissions (
      role_id, permission_id, can_create, can_read, can_update, can_delete,
      status, user_id_registration
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id, role_id, permission_id, can_create, can_read, can_update, can_delete, status
  `;
  const values = [
    data.role_id,
    data.permission_id,
    data.can_create || false,
    data.can_read || false,
    data.can_update || false,
    data.can_delete || false,
    data.status || 'active',
    userId
  ];
  const result = await pool.query(query, values);
  return result.rows[0];
};

/**
 * Asignar múltiples permisos a un rol
 */
const assignBulk = async (roleId, permissions, userId) => {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const results = [];

    for (const perm of permissions) {
      // Verificar si ya existe
      const existing = await exists(roleId, perm.permission_id);

      if (existing) {
        // Actualizar
        const updateQuery = `
          UPDATE roles_permissions
          SET can_create = $3, can_read = $4, can_update = $5, can_delete = $6,
              status = 'active', user_id_modification = $7, date_time_modification = NOW()
          WHERE role_id = $1 AND permission_id = $2
          RETURNING id, role_id, permission_id, can_create, can_read, can_update, can_delete
        `;
        const updateResult = await client.query(updateQuery, [
          roleId,
          perm.permission_id,
          perm.can_create || false,
          perm.can_read || false,
          perm.can_update || false,
          perm.can_delete || false,
          userId
        ]);
        results.push(updateResult.rows[0]);
      } else {
        // Insertar
        const insertQuery = `
          INSERT INTO roles_permissions (
            role_id, permission_id, can_create, can_read, can_update, can_delete,
            status, user_id_registration
          ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
          RETURNING id, role_id, permission_id, can_create, can_read, can_update, can_delete
        `;
        const insertResult = await client.query(insertQuery, [
          roleId,
          perm.permission_id,
          perm.can_create || false,
          perm.can_read || false,
          perm.can_update || false,
          perm.can_delete || false,
          userId
        ]);
        results.push(insertResult.rows[0]);
      }
    }

    await client.query('COMMIT');
    return results;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Actualizar permisos CRUD de una asignación
 */
const update = async (id, data, userId) => {
  const fields = [];
  const values = [];
  let paramIndex = 1;

  if (data.can_create !== undefined) {
    fields.push(`can_create = $${paramIndex++}`);
    values.push(data.can_create);
  }
  if (data.can_read !== undefined) {
    fields.push(`can_read = $${paramIndex++}`);
    values.push(data.can_read);
  }
  if (data.can_update !== undefined) {
    fields.push(`can_update = $${paramIndex++}`);
    values.push(data.can_update);
  }
  if (data.can_delete !== undefined) {
    fields.push(`can_delete = $${paramIndex++}`);
    values.push(data.can_delete);
  }
  if (data.status !== undefined) {
    fields.push(`status = $${paramIndex++}`);
    values.push(data.status);
  }

  fields.push(`user_id_modification = $${paramIndex++}`);
  values.push(userId);
  fields.push(`date_time_modification = NOW()`);

  values.push(id);

  const query = `
    UPDATE roles_permissions
    SET ${fields.join(', ')}
    WHERE id = $${paramIndex}
    RETURNING id, role_id, permission_id, can_create, can_read, can_update, can_delete, status
  `;

  const result = await pool.query(query, values);
  return result.rows[0] || null;
};

/**
 * Revocar un permiso de un rol (soft delete)
 */
const revoke = async (id, userId) => {
  const query = `
    UPDATE roles_permissions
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
 * Revocar permiso por role_id y permission_id
 */
const revokeByRoleAndPermission = async (roleId, permissionId, userId) => {
  const query = `
    UPDATE roles_permissions
    SET status = 'inactive',
        user_id_modification = $3,
        date_time_modification = NOW()
    WHERE role_id = $1 AND permission_id = $2
    RETURNING id
  `;
  const result = await pool.query(query, [roleId, permissionId, userId]);
  return result.rows[0] || null;
};

/**
 * Revocar todos los permisos de un rol
 */
const revokeAllByRole = async (roleId, userId) => {
  const query = `
    UPDATE roles_permissions
    SET status = 'inactive',
        user_id_modification = $2,
        date_time_modification = NOW()
    WHERE role_id = $1
    RETURNING id
  `;
  const result = await pool.query(query, [roleId, userId]);
  return result.rows;
};

/**
 * Eliminar permanentemente (hard delete)
 */
const hardDelete = async (id) => {
  const query = `DELETE FROM roles_permissions WHERE id = $1 RETURNING id`;
  const result = await pool.query(query, [id]);
  return result.rows[0] || null;
};

module.exports = {
  getByRoleId,
  getByRoleIdGrouped,
  getById,
  exists,
  assign,
  assignBulk,
  update,
  revoke,
  revokeByRoleAndPermission,
  revokeAllByRole,
  hardDelete
};
