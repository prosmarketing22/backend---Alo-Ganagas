const pool = require('../config/db');

const upsert = async ({ user_id, token, platform }) => {
  const query = `
    INSERT INTO user_push_tokens (user_id, token, platform, created_at, updated_at)
    VALUES ($1, $2, $3, NOW(), NOW())
    ON CONFLICT (token) DO UPDATE
      SET user_id = EXCLUDED.user_id,
          platform = EXCLUDED.platform,
          updated_at = NOW()
    RETURNING *
  `;
  const result = await pool.query(query, [user_id, token, platform]);
  return result.rows[0];
};

const remove = async (token) => {
  const query = `DELETE FROM user_push_tokens WHERE token = $1 RETURNING id`;
  const result = await pool.query(query, [token]);
  return result.rowCount > 0;
};

const removeByUser = async (user_id, token) => {
  const query = `DELETE FROM user_push_tokens WHERE user_id = $1 AND token = $2 RETURNING id`;
  const result = await pool.query(query, [user_id, token]);
  return result.rowCount > 0;
};

const getByUserId = async (user_id) => {
  const query = `SELECT token, platform FROM user_push_tokens WHERE user_id = $1`;
  const result = await pool.query(query, [user_id]);
  return result.rows;
};

const removeMany = async (tokens = []) => {
  if (tokens.length === 0) return 0;
  const query = `DELETE FROM user_push_tokens WHERE token = ANY($1::text[])`;
  const result = await pool.query(query, [tokens]);
  return result.rowCount;
};

module.exports = {
  upsert,
  remove,
  removeByUser,
  getByUserId,
  removeMany
};
