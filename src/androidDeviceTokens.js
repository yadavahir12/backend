import { randomUUID } from 'node:crypto'
import { pool } from './db.js'

export async function registerAndroidDeviceToken(userId, token, database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to store Android device tokens')
  const result = await database.query(
    `INSERT INTO android_device_tokens (id, user_id, token, platform)
     VALUES ($1, $2, $3, 'android')
     ON CONFLICT (token) DO UPDATE
       SET updated_at = now()
       WHERE android_device_tokens.user_id = EXCLUDED.user_id
     RETURNING id`,
    [randomUUID(), userId, token],
  )
  if (!result.rows[0]) {
    const error = new Error('FCM token is already registered to another user')
    error.code = 'FCM_TOKEN_IN_USE'
    throw error
  }
  return result.rows[0]
}

export async function removeAndroidDeviceToken(userId, tokenId, database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to remove Android device tokens')
  const result = await database.query(
    'DELETE FROM android_device_tokens WHERE id = $1 AND user_id = $2 RETURNING id',
    [tokenId, userId],
  )
  return result.rows[0] || null
}

export async function getAndroidDeviceTokensForUser(userId, database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to send Android notifications')
  const result = await database.query(
    `SELECT t.token
     FROM android_device_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.user_id = $1 AND u.status = 'active'
     ORDER BY t.created_at`,
    [userId],
  )
  return result.rows.map((row) => row.token)
}

export async function getAndroidDeviceTokenSummaryForUsername(username, database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to inspect Android device tokens')
  const result = await database.query(
    `SELECT u.status, COUNT(t.id)::int AS token_count
     FROM users u
     LEFT JOIN android_device_tokens t ON t.user_id = u.id AND t.platform = 'android'
     WHERE u.username = $1
     GROUP BY u.status`,
    [username],
  )
  const row = result.rows[0]
  return row
    ? {
        found: true,
        active: row.status === 'active',
        activeAndroidTokenCount: row.status === 'active' ? row.token_count : 0,
      }
    : { found: false, active: false, activeAndroidTokenCount: 0 }
}

export async function getAllAndroidDeviceTokens(database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to send Android notifications')
  const result = await database.query(
    `SELECT t.token
     FROM android_device_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE u.status = 'active'
     ORDER BY t.created_at`,
  )
  return result.rows.map((row) => row.token)
}

export async function deleteAndroidDeviceTokens(tokens, database = pool) {
  if (!database) throw new Error('DATABASE_URL is required to clean up Android device tokens')
  if (!tokens.length) return 0
  const result = await database.query(
    'DELETE FROM android_device_tokens WHERE token = ANY($1::text[])',
    [tokens],
  )
  return result.rowCount
}
