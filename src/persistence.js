import { randomUUID } from 'node:crypto'
import { pool, withTransaction } from './db.js'
import { calculateDiamondWinReward, generateFairGameResult } from './gameRules.js'
import { normalizeMobileNumber } from './mobileNumber.js'
import { matchesOwnerEmail } from './ownerAccess.js'
import { toDirectMessageImageDataUrl } from './directMessageAttachments.js'

export function mapUser(row) {
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    status: row.status,
    displayName: row.display_name ?? row.displayName,
  }
}

function mapDirectCurrentUser(row) {
  return {
    id: row.mine_user_id,
    username: String(row.mine_username || '').replace(/^@/, '').toLowerCase(),
    displayName: row.mine_display_name || row.mine_username,
    avatarUrl: row.mine_avatar_url || null,
  }
}

export function mapProfile(row) {
  if (!row) return null
  return {
    userId: row.user_id ?? row.userId,
    displayName: row.display_name ?? row.displayName,
    bio: row.bio || '',
    avatarUrl: row.avatar_url ?? row.avatarUrl ?? null,
    level: row.level,
    experience: row.experience,
    privacy: row.privacy || {},
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  }
}

export function mapWallet(row) {
  if (!row) return null
  return {
    userId: row.user_id ?? row.userId,
    balance: row.balance,
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  }
}

export function mapDiamondWallet(row) {
  if (!row) return null
  const balance = Number(row.balance)
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('INVALID_DIAMOND_WALLET_BALANCE')
  return {
    userId: row.user_id ?? row.userId,
    balance,
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  }
}

export function mapCoinTransaction(row) {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id ?? row.userId,
    type: row.type,
    amount: row.amount,
    balanceBefore: row.balance_before ?? row.balanceBefore,
    balanceAfter: row.balance_after ?? row.balanceAfter,
    referenceType: row.reference_type ?? row.referenceType ?? null,
    referenceId: row.reference_id ?? row.referenceId ?? null,
    description: row.description || '',
    idempotencyKey: row.idempotency_key ?? row.idempotencyKey ?? null,
    createdAt: row.created_at ?? row.createdAt,
  }
}

export function mapGroup(row) {
  if (!row) return null
  const latestMessage = row.latest_message ?? row.latestMessage
  const group = {
    id: row.id,
    name: row.name,
    icon: row.icon_url ?? row.icon ?? null,
    ownerId: row.owner_id ?? row.ownerId,
    visibility: row.visibility,
    memberCount: Number(row.member_count ?? row.memberCount ?? 0),
    createdAt: row.created_at ?? row.createdAt,
  }
  if (latestMessage) group.latestMessage = latestMessage
  return group
}

export function mapMessage(row) {
  if (!row) return null
  const deletedAt = row.deleted_at ?? row.deletedAt ?? null
  const replyToMessageId = row.reply_to_message_id ?? row.replyToMessageId ?? null
  return {
    id: row.id,
    groupId: row.group_id ?? row.groupId,
    senderId: row.sender_id ?? row.senderId,
    senderName: row.sender_name ?? row.senderName,
    senderUsername: row.sender_username ?? row.senderUsername ?? null,
    senderAvatarUrl: row.sender_avatar_url ?? row.senderAvatarUrl ?? null,
    text: deletedAt ? 'This message was deleted' : row.text,
    emoji: deletedAt ? null : row.emoji ?? null,
    createdAt: row.created_at ?? row.createdAt,
    deletedAt,
    replyTo: replyToMessageId ? {
      id: replyToMessageId,
      senderName: row.reply_sender_name ?? null,
      text: row.reply_text ?? '',
      emoji: row.reply_emoji ?? null,
      deletedAt: row.reply_deleted_at ?? null,
    } : null,
  }
}

export function mapGameRound(row) {
  if (!row) return null
  return {
    id: row.id,
    roundNumber: Number(row.round_number ?? row.roundNumber),
    status: row.status,
    startTime: row.start_time ?? row.startTime,
    endTime: row.end_time ?? row.endTime,
    colors: row.colors,
    result: row.result ?? null,
    resultGeneratedAt: row.result_generated_at ?? row.resultGeneratedAt ?? null,
    pausedAt: row.paused_at ?? row.pausedAt ?? null,
  }
}

export function mapPrediction(row) {
  if (!row) return null
  const roundNumber = row.round_number ?? row.roundNumber
  const result = Object.hasOwn(row, 'round_result') ? row.round_result : row.result
  const roundStatus = Object.hasOwn(row, 'round_status') ? row.round_status : row.roundStatus
  return {
    id: row.id,
    userId: row.user_id ?? row.userId,
    roundId: row.round_id ?? row.roundId,
    ...(roundNumber == null ? {} : { roundNumber: Number(roundNumber) }),
    selectedColor: row.selected_color ?? row.selectedColor,
    virtualCoinAmount: row.virtual_coin_amount ?? row.virtualCoinAmount,
    status: row.status,
    reward: row.reward ?? 0,
    ...(row.diamond_reward === undefined && row.diamondReward === undefined
      ? {}
      : { diamondReward: Number(row.diamond_reward ?? row.diamondReward) }),
    createdAt: row.created_at ?? row.createdAt,
    ...(result === undefined ? {} : { result }),
    ...(roundStatus === undefined ? {} : { roundStatus }),
  }
}

export function mapNotification(row) {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id ?? row.userId,
    type: row.type,
    title: row.title,
    body: row.body,
    readAt: row.read_at ?? row.readAt ?? null,
    createdAt: row.created_at ?? row.createdAt,
  }
}

export async function createUser({ id = randomUUID(), username, email = null, mobileNumber = null, passwordHash, displayName }, database = pool) {
  return withTransaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO users (id, username, email, mobile_number, password_hash)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, username, email, role, status`,
      [id, username, email, mobileNumber, passwordHash],
    )
    const user = inserted.rows[0]
    const profile = await client.query(
      `INSERT INTO profiles (user_id, display_name)
       VALUES ($1, $2)
       RETURNING user_id, display_name, bio, avatar_url, level, experience, privacy, created_at, updated_at`,
      [user.id, displayName],
    )
    const wallet = await client.query(
      `INSERT INTO coin_wallets (user_id, balance)
       VALUES ($1, 120)
       RETURNING user_id, balance, created_at, updated_at`,
      [user.id],
    )
    await client.query(
      `INSERT INTO diamond_wallets (user_id, balance)
       VALUES ($1, 0)`,
      [user.id],
    )
    await client.query(
      `INSERT INTO coin_transactions
         (id, user_id, type, amount, balance_before, balance_after, reference_type, reference_id, description, idempotency_key)
       VALUES ($1, $2, 'SIGNUP_BONUS', 120, 0, 120, 'signup', $3, 'Signup bonus', $4)`,
      [randomUUID(), user.id, user.id, `signup-bonus:${user.id}`],
    )
    return {
      user: mapUser({ ...user, display_name: displayName }),
      profile: mapProfile(profile.rows[0]),
      wallet: mapWallet(wallet.rows[0]),
    }
  }, database)
}

export async function getUserByLogin(login, database = pool) {
  const identifier = String(login || '').trim()
  const mobileNumber = normalizeMobileNumber(identifier)
  const result = await database.query(
    `SELECT u.id, u.username, u.email, u.password_hash, u.role, u.status,
            p.display_name
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE lower(u.username) = lower($1) OR lower(u.email) = lower($1)
        OR ($2::text IS NOT NULL AND u.mobile_number = $2)
     ORDER BY CASE
       WHEN lower(u.username) = lower($1) THEN 0
       WHEN lower(u.email) = lower($1) THEN 1
       ELSE 2
     END
     LIMIT 1`,
    [identifier, mobileNumber],
  )
  return result.rows[0] || null
}

export async function getUserById(userId, database = pool) {
  const result = await database.query(
    `SELECT u.id, u.username, u.email, u.role, u.status, p.display_name
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.id = $1`,
    [userId],
  )
  const row = result.rows[0]
  return mapUser(row)
}

export async function getMyProfile(userId, database = pool) {
  const [userResult, profileResult, walletResult] = await Promise.all([
    database.query(
      `SELECT u.id, u.username, u.email, u.role, u.status, p.display_name
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [userId],
    ),
    database.query(
      `SELECT user_id, display_name, bio, avatar_url, level, experience, privacy, created_at, updated_at
       FROM profiles WHERE user_id = $1`,
      [userId],
    ),
    database.query(
      `SELECT user_id, balance, created_at, updated_at
       FROM coin_wallets WHERE user_id = $1`,
      [userId],
    ),
  ])
  if (!userResult.rows[0]) return null
  return {
    user: mapUser(userResult.rows[0]),
    profile: mapProfile(profileResult.rows[0]),
    wallet: mapWallet(walletResult.rows[0]),
  }
}

export async function getProfileByUsername(username, database = pool, configuredOwnerEmail) {
  const userResult = await database.query(
    `SELECT u.id, u.username, u.email, p.display_name, p.bio, p.avatar_url, p.level, p.experience,
            (SELECT count(*)::int FROM follows f WHERE f.following_id = u.id) AS followers,
            (SELECT count(*)::int FROM follows f WHERE f.follower_id = u.id) AS following
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE lower(u.username) = lower($1) AND u.status = 'active'`,
    [username],
  )
  const user = userResult.rows[0]
  if (!user) return null
  return {
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      hasOwnerFrame: matchesOwnerEmail(user.email, configuredOwnerEmail),
    },
    profile: {
      userId: user.id,
      displayName: user.display_name || user.username,
      bio: user.bio || '',
      avatarUrl: user.avatar_url || null,
      level: user.level,
      experience: user.experience,
      followers: user.followers,
      following: user.following,
    },
  }
}

export async function updateProfile(userId, { username, displayName, bio, avatarUrl }, database = pool) {
  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT u.id, u.username, u.email, u.role, u.status, p.display_name
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [userId],
    )
    if (!existing.rows[0]) return null
    const currentUser = existing.rows[0]
    const nextUsername = username?.trim() || null
    const nextDisplayName = displayName?.trim() || currentUser.display_name || currentUser.username
    const updatedUser = await client.query(
      `UPDATE users
       SET username = COALESCE($2, username), updated_at = now()
       WHERE id = $1
       RETURNING id, username, email, role, status`,
      [userId, nextUsername],
    )
    const updatedProfile = await client.query(
      `UPDATE profiles
       SET display_name = $2, bio = COALESCE($3, bio),
           avatar_url = CASE WHEN $4::boolean THEN $5::text ELSE avatar_url END,
           updated_at = now()
       WHERE user_id = $1
       RETURNING user_id, display_name, bio, avatar_url, level, experience, privacy, created_at, updated_at`,
      [userId, nextDisplayName, bio === undefined ? null : String(bio), avatarUrl !== undefined, avatarUrl ?? null],
    )
    return {
      user: mapUser({ ...updatedUser.rows[0], display_name: nextDisplayName }),
      profile: mapProfile(updatedProfile.rows[0]),
    }
  }, database)
}

export async function getWallet(userId, database = pool) {
  const result = await database.query(
    `SELECT user_id, balance, created_at, updated_at
     FROM coin_wallets WHERE user_id = $1`,
    [userId],
  )
  return mapWallet(result.rows[0])
}

export async function getDiamondWallet(userId, database = pool) {
  const result = await database.query(
    `SELECT user_id, balance, created_at, updated_at
     FROM diamond_wallets WHERE user_id = $1`,
    [userId],
  )
  return mapDiamondWallet(result.rows[0])
}

export async function getWalletTransactions(userId, database = pool) {
  const result = await database.query(
    `SELECT id, user_id, type, amount, balance_before, balance_after,
            reference_type, reference_id, description, idempotency_key, created_at
     FROM coin_transactions
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  )
  return result.rows.map(mapCoinTransaction)
}

function mapAdminCoinUser(row) {
  if (!row) return null
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name || row.username,
    balance: Number(row.balance || 0),
    status: row.status,
  }
}

export async function getAdminCoinsDashboard(database = pool) {
  const result = await database.query(
    `SELECT
       (SELECT count(*)::int FROM users) AS registered_users,
       (SELECT COALESCE(sum(balance), 0)::numeric::text FROM coin_wallets) AS total_coins_held,
       (SELECT COALESCE(sum(amount), 0)::numeric::text
        FROM coin_transactions WHERE type = 'ADMIN_ADJUSTMENT' AND amount > 0) AS total_admin_credited,
       (SELECT COALESCE(sum(abs(amount)), 0)::numeric::text
        FROM coin_transactions WHERE type = 'ADMIN_ADJUSTMENT' AND amount < 0) AS total_admin_deducted,
       (SELECT count(*)::int FROM coin_transactions WHERE type = 'ADMIN_ADJUSTMENT') AS admin_adjustments`,
  )
  const row = result.rows[0]
  return {
    registeredUsers: Number(row.registered_users),
    totalCoinsHeld: Number(row.total_coins_held),
    totalAdminCredited: Number(row.total_admin_credited),
    totalAdminDeducted: Number(row.total_admin_deducted),
    adminAdjustments: Number(row.admin_adjustments),
  }
}

export async function getAdminCoinUsers({ search = '', limit = 20, offset = 0 }, database = pool) {
  const pattern = search.trim() ? `%${search.trim()}%` : null
  const filter = `($1::text IS NULL OR u.id::text ILIKE $1 OR u.username ILIKE $1)`
  const count = await database.query(
    `SELECT count(*)::int AS total
     FROM users u
     WHERE ${filter}`,
    [pattern],
  )
  const result = await database.query(
    `SELECT u.id, u.username, u.status,
            COALESCE(p.display_name, u.username) AS full_name,
            COALESCE(w.balance, 0)::int AS balance
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN coin_wallets w ON w.user_id = u.id
     WHERE ${filter}
     ORDER BY u.created_at DESC, u.id
     LIMIT $2 OFFSET $3`,
    [pattern, limit, offset],
  )
  return { items: result.rows.map(mapAdminCoinUser), total: Number(count.rows[0].total), limit, offset }
}

export async function getAdminCoinUser(identifier, database = pool) {
  const result = await database.query(
    `SELECT u.id, u.username, u.status,
            COALESCE(p.display_name, u.username) AS full_name,
            COALESCE(w.balance, 0)::int AS balance
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN coin_wallets w ON w.user_id = u.id
     WHERE u.id::text = $1 OR lower(u.username) = lower($1)
     LIMIT 1`,
    [identifier],
  )
  return mapAdminCoinUser(result.rows[0])
}

export async function getAdminCoinTransactions({ userId = '', type = 'all', from = null, to = null, limit = 20, offset = 0 }, database = pool) {
  const values = []
  const conditions = []
  if (userId) {
    values.push(userId)
    conditions.push(`ct.user_id::text = $${values.length}`)
  }
  if (type === 'credit') conditions.push('ct.amount > 0')
  if (type === 'debit') conditions.push('ct.amount < 0')
  if (from) {
    values.push(from)
    conditions.push(`ct.created_at >= $${values.length}`)
  }
  if (to) {
    values.push(to)
    conditions.push(`ct.created_at < $${values.length}`)
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const count = await database.query(
    `SELECT count(*)::int AS total
     FROM coin_transactions ct
     ${where}`,
    values,
  )
  const pageValues = [...values, limit, offset]
  const result = await database.query(
    `SELECT ct.id, ct.user_id, u.username,
            CASE WHEN ct.amount > 0 THEN 'CREDIT' ELSE 'DEBIT' END AS transaction_type,
            abs(ct.amount::bigint)::text AS amount, ct.balance_before, ct.balance_after,
            CASE WHEN ct.type = 'ADMIN_ADJUSTMENT' AND ct.reference_type = 'admin_adjustment'
              THEN ct.reference_id ELSE NULL END AS admin_id,
            ct.description, ct.created_at
     FROM coin_transactions ct
     JOIN users u ON u.id = ct.user_id
     WHERE ${conditions.length ? conditions.join(' AND ') : 'TRUE'}
     ORDER BY ct.created_at DESC, ct.id DESC
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  )
  return {
    items: result.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      username: row.username,
      type: row.transaction_type,
      amount: Number(row.amount),
      previousBalance: Number(row.balance_before),
      newBalance: Number(row.balance_after),
      adminId: row.admin_id,
      reason: row.description || '',
      createdAt: row.created_at,
    })),
    total: Number(count.rows[0].total),
    limit,
    offset,
  }
}

export async function adjustWallet(userId, { amount, type, description, referenceType = null, referenceId = null, idempotencyKey = null, actorId = null }, database = pool) {
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 2_147_483_647) throw new Error('INVALID_COIN_ADJUSTMENT')
  return withTransaction(async (client) => {
    const replayIfPresent = async (lockWallet = false) => {
      if (!idempotencyKey) return null
      const existingResult = await client.query(
        `SELECT id, user_id, type, amount, balance_before, balance_after,
                reference_type, reference_id, description, idempotency_key, created_at
         FROM coin_transactions WHERE idempotency_key = $1`,
        [idempotencyKey],
      )
      const existing = existingResult.rows[0]
      if (!existing) return null
      if (existing.user_id !== userId
        || existing.type !== type
        || Number(existing.amount) !== amount
        || (existing.description || '') !== (description || '')
        || (existing.reference_type ?? null) !== referenceType
        || (existing.reference_id ?? null) !== (referenceId == null ? null : String(referenceId))) {
        throw new Error('IDEMPOTENCY_CONFLICT')
      }
      const wallet = await client.query(
        `SELECT user_id, balance, created_at, updated_at
         FROM coin_wallets WHERE user_id = $1${lockWallet ? ' FOR UPDATE' : ''}`,
        [userId],
      )
      if (!wallet.rows[0]) throw new Error('WALLET_NOT_FOUND')
      return { wallet: mapWallet(wallet.rows[0]), transaction: mapCoinTransaction(existing), duplicate: true }
    }

    const previousAttempt = await replayIfPresent()
    if (previousAttempt) return previousAttempt

    const locked = await client.query(
      `SELECT user_id, balance, created_at, updated_at
       FROM coin_wallets WHERE user_id = $1 FOR UPDATE`,
      [userId],
    )
    const currentWallet = locked.rows[0]
    if (!currentWallet) throw new Error('WALLET_NOT_FOUND')
    const concurrentAttempt = await replayIfPresent(true)
    if (concurrentAttempt) return concurrentAttempt
    if (currentWallet.balance + amount < 0) throw new Error('INSUFFICIENT_COINS')
    if (currentWallet.balance + amount > 2_147_483_647) throw new Error('BALANCE_LIMIT_EXCEEDED')

    const updated = await client.query(
      `UPDATE coin_wallets
       SET balance = balance + $2, updated_at = now()
       WHERE user_id = $1
       RETURNING user_id, balance, created_at, updated_at`,
      [userId, amount],
    )
    const transaction = await client.query(
      `INSERT INTO coin_transactions
         (id, user_id, type, amount, balance_before, balance_after, reference_type, reference_id, description, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, user_id, type, amount, balance_before, balance_after,
                 reference_type, reference_id, description, idempotency_key, created_at`,
      [
        randomUUID(),
        userId,
        type,
        amount,
        currentWallet.balance,
        updated.rows[0].balance,
        referenceType,
        referenceId == null ? null : String(referenceId),
        description || '',
        idempotencyKey,
      ],
    )
    if (actorId) {
      await client.query(
        `INSERT INTO audit_events (id, actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, 'admin.wallet.adjusted', 'user_wallet', $3, $4::jsonb)`,
        [randomUUID(), actorId, userId, JSON.stringify({
          amount,
          type,
          description: description || '',
          transactionId: transaction.rows[0].id,
        })],
      )
    }
    return { wallet: mapWallet(updated.rows[0]), transaction: mapCoinTransaction(transaction.rows[0]), duplicate: false }
  }, database)
}

export async function getCurrentGameRound(colors, database = pool) {
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [684029])
    const expired = await client.query(
      `SELECT id, round_number, status, start_time, end_time, result, result_generated_at, paused_at
       FROM game_rounds
       WHERE status = 'active' AND end_time <= now() AND result IS NULL
       ORDER BY round_number DESC
       LIMIT 1
       FOR UPDATE`,
    )
    if (expired.rows[0]) await settleRound(client, expired.rows[0], colors)
    const active = await client.query(
      `SELECT id, round_number, status, start_time, end_time, result, result_generated_at, paused_at
       FROM game_rounds
       WHERE status IN ('active', 'paused')
       ORDER BY round_number DESC
       LIMIT 1
       FOR UPDATE`,
    )
    if (active.rows[0]) return mapGameRound({ ...active.rows[0], colors })
    const latest = await client.query('SELECT COALESCE(MAX(round_number), 2048) AS round_number FROM game_rounds')
    const startTime = new Date()
    const endTime = new Date(startTime.getTime() + 42000)
    const created = await client.query(
      `INSERT INTO game_rounds (id, round_number, status, start_time, end_time)
       VALUES ($1, $2, 'active', $3, $4)
       RETURNING id, round_number, status, start_time, end_time, result, result_generated_at, paused_at`,
      [randomUUID(), Number(latest.rows[0].round_number) + 1, startTime, endTime],
    )
    return mapGameRound({ ...created.rows[0], colors })
  }, database)
}

async function settleRound(client, round, colors) {
  const result = generateFairGameResult(colors)
  const completed = await client.query(
    `UPDATE game_rounds
     SET status = 'completed', result = $2, result_generated_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'active' AND result IS NULL
     RETURNING id, round_number, status, start_time, end_time, result, result_generated_at, paused_at`,
    [round.id, result],
  )
  if (!completed.rows[0]) return null
  const winners = await client.query(
    `SELECT id, user_id, virtual_coin_amount
     FROM game_predictions
     WHERE round_id = $1 AND status = 'pending' AND selected_color = $2
     ORDER BY id
     FOR UPDATE`,
    [round.id, result],
  )
  await client.query(
    `UPDATE game_predictions
     SET status = CASE WHEN selected_color = $2 THEN 'won' ELSE 'lost' END
     WHERE round_id = $1 AND status = 'pending'`,
    [round.id, result],
  )
  let unawardedWinningPredictions = 0
  for (const winner of winners.rows) {
    if (winner.user_id == null) {
      unawardedWinningPredictions += 1
      continue
    }
    await creditDiamondWin(client, winner)
  }
  await client.query(
    `INSERT INTO audit_events (id, actor_id, action, entity_type, entity_id, metadata)
     VALUES ($1, NULL, 'game.round.result_generated', 'game_round', $2, $3::jsonb)`,
    [randomUUID(), round.id, JSON.stringify({
      result,
      algorithm: 'node:crypto.randomInt',
      colorCount: colors.length,
      unawardedWinningPredictions,
    })],
  )
  await client.query(
    `INSERT INTO android_game_result_notification_outbox (user_id, round_id, result)
     SELECT DISTINCT user_id, $1::uuid, $2
     FROM game_predictions
     WHERE round_id = $1 AND user_id IS NOT NULL
     ON CONFLICT (user_id, round_id) DO NOTHING`,
    [round.id, result],
  )
  return mapGameRound(completed.rows[0])
}

async function creditDiamondWin(client, prediction) {
  const amount = calculateDiamondWinReward(Number(prediction.virtual_coin_amount))
  const idempotencyKey = `game-win:${prediction.id}`
  await client.query(
    `INSERT INTO diamond_wallets (user_id, balance)
     VALUES ($1, 0)
     ON CONFLICT (user_id) DO NOTHING`,
    [prediction.user_id],
  )
  const wallet = await client.query(
    `SELECT user_id, balance
     FROM diamond_wallets WHERE user_id = $1 FOR UPDATE`,
    [prediction.user_id],
  )
  const currentBalance = Number(wallet.rows[0]?.balance)
  if (!Number.isSafeInteger(currentBalance) || currentBalance < 0) {
    throw new Error('INVALID_DIAMOND_WALLET_BALANCE')
  }
  const nextBalance = currentBalance + amount
  if (!Number.isSafeInteger(nextBalance)) throw new Error('DIAMOND_BALANCE_LIMIT_EXCEEDED')
  const transaction = await client.query(
    `INSERT INTO diamond_transactions
       (id, user_id, type, amount, balance_before, balance_after, reference_type, reference_id, idempotency_key)
     VALUES ($1, $2, 'GAME_WIN', $3, $4, $5, 'game_prediction', $6, $7)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [randomUUID(), prediction.user_id, amount, currentBalance, nextBalance, prediction.id, idempotencyKey],
  )
  if (!transaction.rows[0]) return false
  await client.query(
    `UPDATE diamond_wallets
     SET balance = $2, updated_at = now()
     WHERE user_id = $1`,
    [prediction.user_id, nextBalance],
  )
  return true
}

export async function settleExpiredGameRound(colors, database = pool) {
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [684029])
    const expired = await client.query(
      `SELECT id, round_number, status, start_time, end_time, result, result_generated_at, paused_at
       FROM game_rounds
       WHERE status = 'active' AND end_time <= now() AND result IS NULL
       ORDER BY round_number DESC
       LIMIT 1
       FOR UPDATE`,
    )
    if (!expired.rows[0]) return null
    return settleRound(client, expired.rows[0], colors)
  }, database)
}

export async function claimAndroidGameResultNotifications(limit = 50, database = pool) {
  return withTransaction(async (client) => {
    const result = await client.query(
      `WITH candidates AS (
         SELECT n.id
         FROM android_game_result_notification_outbox n
         JOIN game_rounds gr ON gr.id = n.round_id
         WHERE gr.status = 'completed'
           AND gr.result IS NOT NULL
           AND gr.result = n.result
           AND n.available_at <= now()
           AND (n.status = 'pending' OR (n.status = 'processing' AND n.locked_until <= now()))
         ORDER BY n.created_at
         LIMIT $1
         FOR UPDATE OF n SKIP LOCKED
       )
       UPDATE android_game_result_notification_outbox n
       SET status = 'processing',
           attempts = n.attempts + 1,
           locked_until = now() + interval '2 minutes',
           updated_at = now()
       FROM candidates c, game_rounds gr
       WHERE n.id = c.id AND gr.id = n.round_id
       RETURNING n.id, n.user_id, n.round_id, n.result, gr.round_number`,
      [limit],
    )
    return result.rows
  }, database)
}

export async function markAndroidGameResultNotificationSent(notificationId, database = pool) {
  const result = await database.query(
    `UPDATE android_game_result_notification_outbox
     SET status = 'sent', delivered_at = now(), locked_until = NULL, updated_at = now()
     WHERE id = $1 AND status = 'processing'
     RETURNING id`,
    [notificationId],
  )
  if (!result.rows[0]) throw new Error('ANDROID_GAME_RESULT_NOTIFICATION_CLAIM_LOST')
}

export async function retryAndroidGameResultNotification(notificationId, database = pool) {
  const result = await database.query(
    `UPDATE android_game_result_notification_outbox
     SET status = 'pending',
         available_at = now() + LEAST(interval '5 minutes', interval '5 seconds' * power(2, LEAST(attempts - 1, 6))),
         locked_until = NULL,
         updated_at = now()
     WHERE id = $1 AND status = 'processing'
     RETURNING id`,
    [notificationId],
  )
  if (!result.rows[0]) throw new Error('ANDROID_GAME_RESULT_NOTIFICATION_CLAIM_LOST')
}

export async function getGameRound(roundId, database = pool) {
  const result = await database.query(
    `SELECT id, round_number, status, start_time, end_time, result, result_generated_at, paused_at
     FROM game_rounds WHERE id = $1`,
    [roundId],
  )
  return mapGameRound(result.rows[0])
}

export async function getRoundColorStats(roundId, database = pool) {
  const result = await database.query(
    `SELECT gr.id AS round_id, gr.round_number, gr.status, gr.start_time, gr.end_time,
            gr.result, gr.result_generated_at, gr.paused_at,
            count(gp.id)::int AS total_selections,
            count(DISTINCT gp.user_id)::int AS active_players,
            count(gp.id) FILTER (WHERE gp.selected_color = 'Red')::int AS red_selections,
            count(DISTINCT gp.user_id) FILTER (WHERE gp.selected_color = 'Red')::int AS red_players,
            count(gp.id) FILTER (WHERE gp.selected_color = 'Green')::int AS green_selections,
            count(DISTINCT gp.user_id) FILTER (WHERE gp.selected_color = 'Green')::int AS green_players,
            count(gp.id) FILTER (WHERE gp.selected_color = 'Violet')::int AS violet_selections,
            count(DISTINCT gp.user_id) FILTER (WHERE gp.selected_color = 'Violet')::int AS violet_players
     FROM game_rounds gr
     LEFT JOIN game_predictions gp ON gp.round_id = gr.id
     WHERE gr.id = $1
     GROUP BY gr.id`,
    [roundId],
  )
  const row = result.rows[0]
  if (!row) return null
  const totalSelections = Number(row.total_selections)
  const distribution = (count) => totalSelections ? Number((Number(count) * 100 / totalSelections).toFixed(1)) : 0
  return {
    roundId: row.round_id,
    roundNumber: Number(row.round_number),
    status: row.status,
    startTime: row.start_time,
    endTime: row.end_time,
    result: row.result,
    resultGeneratedAt: row.result_generated_at,
    pausedAt: row.paused_at,
    totalSelections,
    activePlayers: Number(row.active_players),
    colors: {
      Red: { players: Number(row.red_players), selections: Number(row.red_selections), percentage: distribution(row.red_selections) },
      Green: { players: Number(row.green_players), selections: Number(row.green_selections), percentage: distribution(row.green_selections) },
      Violet: { players: Number(row.violet_players), selections: Number(row.violet_selections), percentage: distribution(row.violet_selections) },
    },
  }
}

export async function getGameRoundHistory({ limit, offset, status, from, to }, database = pool) {
  const result = await database.query(
    `WITH filtered AS (
       SELECT id, round_number, status, start_time, end_time, result, result_generated_at,
              (SELECT count(DISTINCT gp.user_id)::int FROM game_predictions gp WHERE gp.round_id = game_rounds.id) AS total_players
       FROM game_rounds
       WHERE ($1::text IS NULL OR status = $1)
         AND ($2::timestamptz IS NULL OR start_time >= $2)
         AND ($3::timestamptz IS NULL OR start_time < $3)
     ),
     totals AS (SELECT count(*)::int AS total_count FROM filtered)
     SELECT page.*, totals.total_count
     FROM totals
     LEFT JOIN LATERAL (
       SELECT * FROM filtered ORDER BY round_number DESC LIMIT $4 OFFSET $5
     ) page ON true`,
    [status || null, from || null, to || null, limit, offset],
  )
  return {
    items: result.rows.filter((row) => row.id).map((row) => ({
      id: row.id,
      roundNumber: Number(row.round_number),
      status: row.status,
      startTime: row.start_time,
      endTime: row.end_time,
      result: row.result,
      resultGeneratedAt: row.result_generated_at,
      totalPlayers: Number(row.total_players),
    })),
    total: Number(result.rows[0]?.total_count || 0),
  }
}

export async function pauseGameRound(roundId, actorId, reason, database = pool) {
  return withTransaction(async (client) => {
    const current = await client.query('SELECT id, status, end_time FROM game_rounds WHERE id = $1 FOR UPDATE', [roundId])
    if (current.rows[0]?.status !== 'active') throw new Error(current.rows[0] ? 'ROUND_NOT_ACTIVE' : 'ROUND_NOT_FOUND')
    if (new Date(current.rows[0].end_time) <= new Date()) throw new Error('ROUND_CLOSED')
    const result = await client.query(
      `UPDATE game_rounds SET status = 'paused', paused_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'active'
       RETURNING id, round_number, status, start_time, end_time, result, result_generated_at, paused_at`,
      [roundId],
    )
    await client.query(
      `INSERT INTO audit_events (id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'game.round.paused', 'game_round', $3, $4::jsonb)`,
      [randomUUID(), actorId, roundId, JSON.stringify({ reason })],
    )
    return mapGameRound(result.rows[0])
  }, database)
}

export async function resumeGameRound(roundId, actorId, database = pool) {
  return withTransaction(async (client) => {
    const current = await client.query('SELECT id, status FROM game_rounds WHERE id = $1 FOR UPDATE', [roundId])
    if (current.rows[0]?.status !== 'paused') throw new Error(current.rows[0] ? 'ROUND_NOT_PAUSED' : 'ROUND_NOT_FOUND')
    const result = await client.query(
      `UPDATE game_rounds
       SET status = 'active', end_time = end_time + (now() - paused_at), paused_at = NULL, updated_at = now()
       WHERE id = $1 AND status = 'paused'
       RETURNING id, round_number, status, start_time, end_time, result, result_generated_at, paused_at`,
      [roundId],
    )
    await client.query(
      `INSERT INTO audit_events (id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'game.round.resumed', 'game_round', $3, '{}'::jsonb)`,
      [randomUUID(), actorId, roundId],
    )
    return mapGameRound(result.rows[0])
  }, database)
}

export async function createPrediction({ id = randomUUID(), userId, roundId, color, amount }, database = pool) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('INVALID_PREDICTION')
  return withTransaction(async (client) => {
    const roundResult = await client.query(
      `SELECT id, status, end_time
       FROM game_rounds WHERE id = $1 FOR UPDATE`,
      [roundId],
    )
    const round = roundResult.rows[0]
    if (!round || round.status !== 'active' || new Date(round.end_time) <= new Date()) throw new Error('ROUND_CLOSED')

    const existing = await client.query(
      `SELECT id FROM game_predictions WHERE user_id = $1 AND round_id = $2`,
      [userId, roundId],
    )
    if (existing.rows[0]) throw new Error('DUPLICATE_PREDICTION')

    const walletResult = await client.query(
      `SELECT user_id, balance
       FROM coin_wallets WHERE user_id = $1 FOR UPDATE`,
      [userId],
    )
    const wallet = walletResult.rows[0]
    if (!wallet) throw new Error('WALLET_NOT_FOUND')
    if (wallet.balance < amount) throw new Error('INSUFFICIENT_COINS')

    const updatedWallet = await client.query(
      `UPDATE coin_wallets SET balance = balance - $2, updated_at = now()
       WHERE user_id = $1
       RETURNING balance`,
      [userId, amount],
    )
    await client.query(
      `INSERT INTO coin_transactions
         (id, user_id, type, amount, balance_before, balance_after, reference_type, reference_id, description, idempotency_key)
       VALUES ($1, $2, 'GAME_ENTRY', $3, $4, $5, 'game_round', $6, $7, $8)`,
      [
        randomUUID(),
        userId,
        -amount,
        wallet.balance,
        updatedWallet.rows[0].balance,
        roundId,
        `Round ${roundId}`,
        `game-prediction:${roundId}:${userId}`,
      ],
    )
    const prediction = await client.query(
      `INSERT INTO game_predictions (id, user_id, round_id, selected_color, virtual_coin_amount)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, round_id, selected_color, virtual_coin_amount, status, reward, created_at`,
      [id, userId, roundId, color, amount],
    )
    return mapPrediction(prediction.rows[0])
  }, database)
}

export async function getGameHistory(userId, database = pool) {
  const result = await database.query(
    `SELECT gp.id, gp.user_id, gp.round_id, gr.round_number, gp.selected_color,
            gp.virtual_coin_amount, gp.status, gp.reward, gp.created_at,
            gr.result AS round_result, gr.status AS round_status,
            COALESCE(dt.amount, 0) AS diamond_reward
     FROM game_predictions gp
     JOIN game_rounds gr ON gr.id = gp.round_id
     LEFT JOIN diamond_transactions dt
       ON dt.user_id = gp.user_id AND dt.type = 'GAME_WIN'
       AND dt.reference_type = 'game_prediction' AND dt.reference_id = gp.id::text
     WHERE gp.user_id = $1
     ORDER BY gp.created_at DESC`,
    [userId],
  )
  return result.rows.map(mapPrediction)
}

export async function getGameResult(predictionId, userId, database = pool) {
  const result = await database.query(
    `SELECT gp.id, gp.user_id, gp.round_id, gr.round_number, gp.selected_color,
            gp.virtual_coin_amount, gp.status, gp.reward, gp.created_at,
            gr.result AS round_result, gr.status AS round_status,
            COALESCE(dt.amount, 0) AS diamond_reward
     FROM game_predictions gp
     JOIN game_rounds gr ON gr.id = gp.round_id
     LEFT JOIN diamond_transactions dt
       ON dt.user_id = gp.user_id AND dt.type = 'GAME_WIN'
       AND dt.reference_type = 'game_prediction' AND dt.reference_id = gp.id::text
     WHERE gp.id = $1 AND gp.user_id = $2`,
    [predictionId, userId],
  )
  return mapPrediction(result.rows[0])
}

export async function followUser(followerId, followingId, database = pool) {
  if (String(followerId).toLowerCase() === String(followingId).toLowerCase()) throw new Error('INVALID_FOLLOW')
  return withTransaction(async (client) => {
    const target = await client.query(
      `SELECT id FROM users WHERE id = $1 AND status = 'active' FOR KEY SHARE`,
      [followingId],
    )
    if (!target.rows[0]) return false
    await client.query(
      `INSERT INTO follows (follower_id, following_id)
       VALUES ($1, $2)
       ON CONFLICT (follower_id, following_id) DO NOTHING`,
      [followerId, followingId],
    )
    return true
  }, database)
}

export async function unfollowUser(followerId, followingId, database = pool) {
  await database.query(
    `DELETE FROM follows WHERE follower_id = $1 AND following_id = $2`,
    [followerId, followingId],
  )
}

export async function getFollowStatus(followerId, followingId, database = pool) {
  const result = await database.query(
    `SELECT EXISTS (
       SELECT 1 FROM follows WHERE follower_id = $1 AND following_id = $2
     ) AS following`,
    [followerId, followingId],
  )
  return result.rows[0].following
}

export async function getNotifications(userId, database = pool) {
  const result = await database.query(
    `SELECT id, user_id, type, title, body, read_at, created_at
     FROM notifications WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  )
  return result.rows.map(mapNotification)
}

export async function markNotificationsRead(userId, database = pool) {
  await database.query(
    `UPDATE notifications SET read_at = now()
     WHERE user_id = $1 AND read_at IS NULL`,
    [userId],
  )
}

export async function getPersistentLeaderboard(metric, database = pool) {
  if (metric === 'coins') {
    const result = await database.query(
      `SELECT u.id, u.username, u.email, p.display_name, p.avatar_url, p.level,
              COALESCE(w.balance, 0)::int AS coins
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN coin_wallets w ON w.user_id = u.id
       WHERE u.status = 'active'
       ORDER BY coins DESC, u.created_at ASC`,
    )
    return result.rows
  }
  const result = await database.query(
    `SELECT u.id, u.username, u.email, u.role, u.status,
            COALESCE(p.display_name, u.username) AS display_name,
            count(gp.id)::int AS games,
            count(gp.id) FILTER (WHERE gp.status = 'won')::int AS wins
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN game_predictions gp ON gp.user_id = u.id
     WHERE u.status = 'active'
     GROUP BY u.id, p.display_name
     ORDER BY wins DESC, games DESC, u.created_at ASC`,
  )
  return result.rows
}

export async function getDiamondActivityLeaderboard(period, database = pool) {
  if (period === 'all_time') {
    const result = await database.query(
      `SELECT u.id, u.username, u.email, p.display_name, p.avatar_url, p.level,
              COALESCE(dw.balance, 0)::bigint AS points
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN diamond_wallets dw ON dw.user_id = u.id
       WHERE u.status = 'active'
       ORDER BY points DESC, u.created_at ASC`,
    )
    return result.rows
  }

  const periodFilter = {
    daily: `dt.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
      AND dt.created_at < ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day') AT TIME ZONE 'Asia/Kolkata')`,
    weekly: `dt.created_at >= now() - interval '7 days'
      AND dt.created_at < now()`,
    monthly: `dt.created_at >= now() - interval '30 days'
      AND dt.created_at < now()`,
  }[period]
  if (!periodFilter) throw new Error('INVALID_LEADERBOARD_PERIOD')

  const result = await database.query(
    `SELECT u.id, u.username, u.email, p.display_name, p.avatar_url, p.level,
            COALESCE(sum(dt.amount), 0)::bigint AS points
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN diamond_transactions dt
       ON dt.user_id = u.id AND ${periodFilter}
     WHERE u.status = 'active'
     GROUP BY u.id, p.display_name, p.avatar_url, p.level
     ORDER BY points DESC, u.created_at ASC`,
  )
  return result.rows
}

export async function getAdminStats(database = pool) {
  const result = await database.query(
    `SELECT
       (SELECT count(*)::int FROM users) AS users,
       (SELECT count(*)::int FROM groups WHERE status = 'active') AS groups,
       (SELECT count(*)::int FROM messages WHERE deleted_at IS NULL) AS messages,
       (SELECT count(*)::int FROM game_rounds) AS rounds,
       (SELECT count(*)::int FROM coin_transactions) AS transactions,
       (SELECT count(*)::int FROM game_predictions) AS predictions`,
  )
  return result.rows[0]
}

export async function getGroups(database = pool, userId = null) {
  const result = await database.query(
    `SELECT g.id, g.name, g.icon_url, g.owner_id, g.visibility, g.created_at,
            COALESCE(m.member_count, 0)::int AS member_count,
            latest.latest_message
     FROM groups g
     LEFT JOIN LATERAL (
       SELECT count(*) AS member_count
       FROM group_members gm WHERE gm.group_id = g.id
     ) m ON true
     LEFT JOIN LATERAL (
       SELECT jsonb_build_object(
                'text', CASE WHEN msg.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE msg.text END,
                'senderName', COALESCE(p.display_name, u.username),
                'createdAt', msg.created_at
              ) AS latest_message
       FROM messages msg
       JOIN users u ON u.id = msg.sender_id
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE msg.group_id = g.id
         AND (g.visibility = 'public' OR EXISTS (
           SELECT 1 FROM group_members viewer
           WHERE viewer.group_id = g.id AND viewer.user_id = $1
         ))
       ORDER BY msg.created_at DESC, msg.id DESC
       LIMIT 1
     ) latest ON true
     WHERE g.status = 'active'
     ORDER BY g.created_at DESC`,
    [userId],
  )
  return result.rows.map(mapGroup)
}

export async function getGroup(groupId, database = pool) {
  const result = await database.query(
    `SELECT g.id, g.name, g.icon_url, g.owner_id, g.visibility, g.created_at,
            count(gm.user_id)::int AS member_count
     FROM groups g
     LEFT JOIN group_members gm ON gm.group_id = g.id
     WHERE g.id = $1 AND g.status = 'active'
     GROUP BY g.id`,
    [groupId],
  )
  return mapGroup(result.rows[0])
}

export async function isGroupMember(groupId, userId, database = pool) {
  const result = await database.query(
    `SELECT 1
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id AND g.status = 'active'
     JOIN users u ON u.id = gm.user_id AND u.status = 'active'
     WHERE gm.group_id = $1 AND gm.user_id = $2`,
    [groupId, userId],
  )
  return Boolean(result.rows[0])
}

export async function getGroupIdsForUser(userId, database = pool) {
  const result = await database.query(
    `SELECT gm.group_id
     FROM group_members gm
     JOIN groups g ON g.id = gm.group_id AND g.status = 'active'
     JOIN users u ON u.id = gm.user_id AND u.status = 'active'
     WHERE gm.user_id = $1`,
    [userId],
  )
  return result.rows.map((row) => row.group_id)
}

export async function getVoiceRoomSeats(groupId, database = pool, configuredOwnerEmail) {
  await database.query('DELETE FROM voice_room_seats WHERE group_id = $1 AND expires_at <= now()', [groupId])
  const result = await database.query(
    `SELECT s.seat_number, s.user_id, s.muted, u.username, u.email,
            COALESCE(p.display_name, u.username) AS display_name, p.avatar_url
     FROM voice_room_seats s
     JOIN users u ON u.id = s.user_id AND u.status = 'active'
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE s.group_id = $1 AND s.expires_at > now()
     ORDER BY s.seat_number`,
    [groupId],
  )
  return result.rows.map((row) => ({
    seatNumber: Number(row.seat_number),
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    avatarUrl: row.avatar_url || null,
    hasOwnerFrame: matchesOwnerEmail(row.email, configuredOwnerEmail),
    muted: row.muted,
    speaking: false,
  }))
}

export async function claimVoiceSeat({ groupId, userId, socketId, seatNumber = null }, database = pool) {
  if (seatNumber != null && (!Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 8)) throw new Error('INVALID_VOICE_SEAT')
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [groupId])
    const membership = await client.query(
      `SELECT 1 FROM group_members gm
       JOIN groups g ON g.id = gm.group_id AND g.status = 'active'
       JOIN users u ON u.id = gm.user_id AND u.status = 'active'
       WHERE gm.group_id = $1 AND gm.user_id = $2`,
      [groupId, userId],
    )
    if (!membership.rows[0]) throw new Error('VOICE_ROOM_FORBIDDEN')

    await client.query('DELETE FROM voice_room_seats WHERE group_id = $1 AND expires_at <= now()', [groupId])
    const existing = await client.query(
      `SELECT seat_number, socket_id FROM voice_room_seats
       WHERE group_id = $1 AND user_id = $2 FOR UPDATE`,
      [groupId, userId],
    )
    if (existing.rows[0]) {
      if (existing.rows[0].socket_id !== socketId) throw new Error('VOICE_SEAT_IN_USE')
      if (seatNumber != null && Number(existing.rows[0].seat_number) !== seatNumber) throw new Error('VOICE_ALREADY_SEATED')
      await client.query(
        `UPDATE voice_room_seats SET expires_at = now() + interval '45 seconds', updated_at = now()
         WHERE group_id = $1 AND user_id = $2`,
        [groupId, userId],
      )
      return Number(existing.rows[0].seat_number)
    }

    const available = seatNumber == null
      ? await client.query(
        `SELECT candidate.seat_number
         FROM generate_series(1, 8) AS candidate(seat_number)
         WHERE NOT EXISTS (
           SELECT 1 FROM voice_room_seats occupied
           WHERE occupied.group_id = $1 AND occupied.seat_number = candidate.seat_number
         )
         ORDER BY candidate.seat_number LIMIT 1`,
        [groupId],
      )
      : await client.query(
        `SELECT $2::smallint AS seat_number
         WHERE NOT EXISTS (
           SELECT 1 FROM voice_room_seats occupied
           WHERE occupied.group_id = $1 AND occupied.seat_number = $2
         )`,
        [groupId, seatNumber],
      )
    if (!available.rows[0]) throw new Error('VOICE_ROOM_FULL')
    const allocatedSeat = Number(available.rows[0].seat_number)
    await client.query(
      `INSERT INTO voice_room_seats (group_id, seat_number, user_id, socket_id, muted)
       VALUES ($1, $2, $3, $4, true)`,
      [groupId, allocatedSeat, userId, socketId],
    )
    return allocatedSeat
  }, database)
}

export async function releaseVoiceSeat({ groupId, userId, socketId }, database = pool) {
  const result = await database.query(
    `DELETE FROM voice_room_seats
     WHERE group_id = $1 AND user_id = $2 AND socket_id = $3
     RETURNING seat_number`,
    [groupId, userId, socketId],
  )
  return result.rows[0] ? Number(result.rows[0].seat_number) : null
}

export async function renewVoiceSeat({ groupId, userId, socketId }, database = pool) {
  const result = await database.query(
    `UPDATE voice_room_seats
     SET expires_at = now() + interval '45 seconds', updated_at = now()
     WHERE group_id = $1 AND user_id = $2 AND socket_id = $3
     RETURNING seat_number`,
    [groupId, userId, socketId],
  )
  return Boolean(result.rows[0])
}

export async function getVoiceSeatSocket({ groupId, userId }, database = pool) {
  const result = await database.query(
    `SELECT socket_id FROM voice_room_seats
     WHERE group_id = $1 AND user_id = $2 AND expires_at > now()`,
    [groupId, userId],
  )
  return result.rows[0]?.socket_id || null
}

export async function setVoiceSeatState({ groupId, userId, socketId, muted }, database = pool) {
  const result = await database.query(
    `UPDATE voice_room_seats
     SET muted = $4, expires_at = now() + interval '45 seconds', updated_at = now()
     WHERE group_id = $1 AND user_id = $2 AND socket_id = $3
     RETURNING seat_number`,
    [groupId, userId, socketId, muted],
  )
  return Boolean(result.rows[0])
}

export async function createGroup({ id = randomUUID(), name, icon = null, ownerId, visibility = 'public' }, database = pool) {
  return withTransaction(async (client) => {
    const inserted = await client.query(
      `INSERT INTO groups (id, name, icon_url, owner_id, visibility)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, icon_url, owner_id, visibility, created_at`,
      [id, name, icon, ownerId, visibility],
    )
    await client.query(
      `INSERT INTO group_members (group_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [id, ownerId],
    )
    return mapGroup({ ...inserted.rows[0], member_count: 1 })
  }, database)
}

export async function joinGroup(groupId, userId, database = pool) {
  return withTransaction(async (client) => {
    const groupResult = await client.query(
      `SELECT id, visibility FROM groups WHERE id = $1 AND status = 'active' FOR UPDATE`,
      [groupId],
    )
    const group = groupResult.rows[0]
    if (!group) return null
    const existing = await client.query(
      `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    )
    if (!existing.rows[0] && group.visibility !== 'public') throw new Error('GROUP_NOT_JOINABLE')
    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO group_members (group_id, user_id, role)
         VALUES ($1, $2, 'member')
         ON CONFLICT (group_id, user_id) DO NOTHING`,
        [groupId, userId],
      )
    }
    const count = await client.query(
      `SELECT count(*)::int AS member_count FROM group_members WHERE group_id = $1`,
      [groupId],
    )
    return { groupId, joined: !existing.rows[0], memberCount: count.rows[0].member_count }
  }, database)
}

export async function getGroupMessages(groupId, database = pool) {
  const result = await database.query(
    `${messageSelect} WHERE m.group_id = $1 ORDER BY m.created_at ASC`,
    [groupId],
  )
  return result.rows.map(mapMessage)
}

const messageSelect = `SELECT m.id, m.group_id, m.sender_id,
       COALESCE(p.display_name, u.username) AS sender_name,
       u.username AS sender_username, p.avatar_url AS sender_avatar_url,
       CASE WHEN m.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE m.text END AS text,
       m.emoji, m.created_at, m.deleted_at, m.reply_to_message_id,
       COALESCE(rp.display_name, ru.username) AS reply_sender_name,
       CASE WHEN r.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE r.text END AS reply_text,
       r.emoji AS reply_emoji, r.deleted_at AS reply_deleted_at
     FROM messages m
     JOIN users u ON u.id = m.sender_id
     LEFT JOIN profiles p ON p.user_id = u.id
     LEFT JOIN messages r ON r.id = m.reply_to_message_id AND r.group_id = m.group_id
     LEFT JOIN users ru ON ru.id = r.sender_id
     LEFT JOIN profiles rp ON rp.user_id = ru.id`

export async function createMessage({ id = randomUUID(), groupId, senderId, text, emoji = null, replyToMessageId = null }, database = pool) {
  return withTransaction(async (client) => {
    if (replyToMessageId) {
      const original = await client.query(
        'SELECT id FROM messages WHERE id = $1 AND group_id = $2',
        [replyToMessageId, groupId],
      )
      if (!original.rows[0]) throw new Error('INVALID_REPLY_REFERENCE')
    }
    const inserted = await client.query(
      `INSERT INTO messages (id, group_id, sender_id, text, emoji, reply_to_message_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [id, groupId, senderId, text, emoji, replyToMessageId],
    )
    const created = Boolean(inserted.rows[0])
    if (!created) {
      const existing = await client.query(
        'SELECT group_id, sender_id FROM messages WHERE id = $1 FOR UPDATE',
        [id],
      )
      if (
        String(existing.rows[0]?.group_id).toLowerCase() !== String(groupId).toLowerCase()
        || String(existing.rows[0]?.sender_id).toLowerCase() !== String(senderId).toLowerCase()
      ) throw new Error('MESSAGE_ID_CONFLICT')
    }
    const result = await client.query(`${messageSelect} WHERE m.id = $1`, [id])
    return { message: mapMessage(result.rows[0]), created }
  }, database)
}

export async function deleteMessage({ messageId, groupId, senderId }, database = pool) {
  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT sender_id, deleted_at
       FROM messages WHERE id = $1 AND group_id = $2
       FOR UPDATE`,
      [messageId, groupId],
    )
    const message = existing.rows[0]
    if (!message) return null
    if (String(message.sender_id).toLowerCase() !== String(senderId).toLowerCase()) {
      throw new Error('MESSAGE_FORBIDDEN')
    }
    if (!message.deleted_at) {
      await client.query(
        `UPDATE messages
         SET deleted_at = now(), text = '', emoji = NULL
         WHERE id = $1 AND group_id = $2 AND sender_id = $3`,
        [messageId, groupId, senderId],
      )
    }
    const result = await client.query(`${messageSelect} WHERE m.id = $1`, [messageId])
    return mapMessage(result.rows[0])
  }, database)
}

const directMessageSelect = `SELECT dm.id, dm.conversation_id, dm.sender_id, dm.client_message_id,
       dm.text, dm.created_at, dm.delivered_at, dm.read_at, dm.deleted_at, dm.reply_to_message_id,
       COALESCE(sp.display_name, su.username) AS sender_name, su.username AS sender_username,
       sa.id AS attachment_id, sa.content_type AS attachment_content_type, sa.content AS attachment_content,
       COALESCE(rp.display_name, ru.username) AS reply_sender_name,
       r.text AS reply_text, r.deleted_at AS reply_deleted_at,
       ra.content_type AS reply_attachment_content_type, ra.content AS reply_attachment_content,
       ru.username AS reply_sender_username,
       recipient.username AS recipient_username
     FROM direct_messages dm
     JOIN users su ON su.id = dm.sender_id
     LEFT JOIN profiles sp ON sp.user_id = su.id
     JOIN direct_conversation_participants recipient_member
       ON recipient_member.conversation_id = dm.conversation_id AND recipient_member.user_id <> dm.sender_id
     JOIN users recipient ON recipient.id = recipient_member.user_id
     LEFT JOIN direct_message_attachments sa ON sa.message_id = dm.id
     LEFT JOIN direct_messages r
       ON r.id = dm.reply_to_message_id AND r.conversation_id = dm.conversation_id
     LEFT JOIN users ru ON ru.id = r.sender_id
     LEFT JOIN profiles rp ON rp.user_id = ru.id
     LEFT JOIN direct_message_attachments ra ON ra.message_id = r.id`

export function mapDirectMessage(row) {
  if (!row) return null
  const deletedAt = row.deleted_at ?? null
  const imageDataUrl = deletedAt
    ? null
    : toDirectMessageImageDataUrl(row.attachment_content_type, row.attachment_content)
  const replyDeletedAt = row.reply_deleted_at ?? null
  const replyToMessageId = row.reply_to_message_id ?? null
  return {
    id: row.id,
    clientMessageId: row.client_message_id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderUsername: String(row.sender_username || '').replace(/^@/, '').toLowerCase(),
    senderName: row.sender_name || row.sender_username,
    recipientUsername: String(row.recipient_username || '').replace(/^@/, '').toLowerCase(),
    text: deletedAt ? '' : row.text,
    imageDataUrl,
    attachmentId: row.attachment_id ?? null,
    attachmentType: imageDataUrl ? 'image' : null,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at ?? null,
    readAt: row.read_at ?? null,
    deliveryStatus: row.read_at ? 'read' : row.delivered_at ? 'delivered' : 'sent',
    deletedAt,
    replyTo: replyToMessageId ? {
      id: replyToMessageId,
      senderName: row.reply_sender_name || row.reply_sender_username || '',
      text: replyDeletedAt ? 'This message was deleted' : row.reply_text || '',
      imageDataUrl: replyDeletedAt
        ? null
        : toDirectMessageImageDataUrl(row.reply_attachment_content_type, row.reply_attachment_content),
      deletedAt: replyDeletedAt,
    } : null,
  }
}

function mapDirectOtherUser(row) {
  return {
    id: row.other_user_id,
    username: String(row.other_username || '').replace(/^@/, '').toLowerCase(),
    displayName: row.other_display_name || row.other_username,
    avatarUrl: row.other_avatar_url || null,
  }
}

const directConversationSelect = `SELECT c.id, c.created_at, c.updated_at,
       mine.user_id AS mine_user_id, mine_user.username AS mine_username,
       COALESCE(mine_profile.display_name, mine_user.username) AS mine_display_name,
       mine_profile.avatar_url AS mine_avatar_url,
       other_member.user_id AS other_user_id, other_user.username AS other_username,
       COALESCE(other_profile.display_name, other_user.username) AS other_display_name,
       other_profile.avatar_url AS other_avatar_url,
       (SELECT count(*)::int FROM direct_messages unread
        WHERE unread.conversation_id = c.id
          AND unread.sender_id <> $1
          AND unread.read_at IS NULL
          AND unread.deleted_at IS NULL) AS unread_count,
       latest.id AS last_message_id
     FROM direct_conversations c
     JOIN direct_conversation_participants mine
       ON mine.conversation_id = c.id AND mine.user_id = $1
     JOIN users mine_user ON mine_user.id = mine.user_id
     LEFT JOIN profiles mine_profile ON mine_profile.user_id = mine_user.id
     JOIN direct_conversation_participants other_member
       ON other_member.conversation_id = c.id AND other_member.user_id <> $1
     JOIN users other_user ON other_user.id = other_member.user_id
     LEFT JOIN profiles other_profile ON other_profile.user_id = other_user.id
     LEFT JOIN LATERAL (
       SELECT id FROM direct_messages
       WHERE conversation_id = c.id
       ORDER BY created_at DESC, id DESC
       LIMIT 1
     ) latest ON true`

async function getDirectMessagesByIds(messageIds, database) {
  if (!messageIds.length) return []
  const result = await database.query(
    `${directMessageSelect} WHERE dm.id = ANY($1::uuid[]) ORDER BY dm.created_at, dm.id`,
    [messageIds],
  )
  return result.rows.map(mapDirectMessage)
}

export async function getDirectConversations(userId, database = pool) {
  const result = await database.query(
    `${directConversationSelect} ORDER BY c.updated_at DESC, c.id`,
    [userId],
  )
  const lastMessages = await getDirectMessagesByIds(
    result.rows.map((row) => row.last_message_id).filter(Boolean),
    database,
  )
  const messagesByConversation = new Map(lastMessages.map((message) => [message.conversationId, message]))
  return result.rows.map((row) => ({
    id: row.id,
    participants: [mapDirectCurrentUser(row), mapDirectOtherUser(row)],
    otherUser: mapDirectOtherUser(row),
    unreadCount: Number(row.unread_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastMessage: messagesByConversation.get(row.id) || null,
  }))
}

export async function getDirectConversation(conversationId, userId, database = pool) {
  const result = await database.query(
    `${directConversationSelect} WHERE c.id = $2`,
    [userId, conversationId],
  )
  const row = result.rows[0]
  if (!row) return null
  const lastMessages = await getDirectMessagesByIds(
    row.last_message_id ? [row.last_message_id] : [],
    database,
  )
  const otherUser = mapDirectOtherUser(row)
  const currentUser = mapDirectCurrentUser(row)
  return {
    id: row.id,
    participants: [currentUser, otherUser],
    otherUser,
    unreadCount: Number(row.unread_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastMessage: lastMessages[0] || null,
  }
}

export async function isDirectConversationParticipant(conversationId, userId, database = pool) {
  const result = await database.query(
    `SELECT 1 FROM direct_conversation_participants
     WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, userId],
  )
  return Boolean(result.rows[0])
}

export async function getOrCreateDirectConversation({ id = randomUUID(), userId, recipientUsername }, database = pool) {
  return withTransaction(async (client) => {
    const recipientResult = await client.query(
      `SELECT u.id FROM users u
       WHERE lower(u.username) = lower($1) AND u.status = 'active'`,
      [recipientUsername],
    )
    const recipientId = recipientResult.rows[0]?.id
    if (!recipientId) return null
    if (String(recipientId).toLowerCase() === String(userId).toLowerCase()) {
      throw new Error('DIRECT_SELF_MESSAGING')
    }

    const [userAId, userBId] = [userId, recipientId].sort((left, right) => (
      String(left).localeCompare(String(right))
    ))
    await client.query(
      `INSERT INTO direct_conversations (id, user_a_id, user_b_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_a_id, user_b_id) DO NOTHING`,
      [id, userAId, userBId],
    )
    const conversationResult = await client.query(
      `SELECT id FROM direct_conversations WHERE user_a_id = $1 AND user_b_id = $2`,
      [userAId, userBId],
    )
    const conversationId = conversationResult.rows[0].id
    await client.query(
      `INSERT INTO direct_conversation_participants (conversation_id, user_id)
       VALUES ($1, $2), ($1, $3)
       ON CONFLICT (conversation_id, user_id) DO NOTHING`,
      [conversationId, userAId, userBId],
    )
    const conversation = await getDirectConversation(conversationId, userId, client)
    return { conversation, created: conversationId === id }
  }, database)
}

export async function getDirectMessages(conversationId, { limit = 50, before } = {}, database = pool) {
  const values = [conversationId, Math.max(1, Math.min(Number(limit) || 50, 100))]
  const beforeIsMessageId = typeof before === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before)
  const beforeClause = beforeIsMessageId
    ? `AND (dm.created_at, dm.id) < (
         SELECT cursor.created_at, cursor.id FROM direct_messages cursor
         WHERE cursor.id = $3 AND cursor.conversation_id = $1
       )`
    : before ? 'AND dm.created_at < $3' : ''
  if (before) values.push(before)
  const result = await database.query(
    `SELECT dm.id FROM direct_messages dm
     WHERE dm.conversation_id = $1 ${beforeClause}
     ORDER BY dm.created_at DESC, dm.id DESC
     LIMIT $2`,
    values,
  )
  return getDirectMessagesByIds(result.rows.map((row) => row.id), database)
}

export async function getDirectMessage(messageId, conversationId, database = pool) {
  const result = await database.query(
    `${directMessageSelect} WHERE dm.id = $1 AND dm.conversation_id = $2`,
    [messageId, conversationId],
  )
  return mapDirectMessage(result.rows[0])
}

export async function createDirectMessage({
  id = randomUUID(),
  attachmentId = randomUUID(),
  conversationId,
  senderId,
  clientMessageId,
  text,
  replyToMessageId = null,
  attachment = null,
}, database = pool) {
  return withTransaction(async (client) => {
    const participant = await client.query(
      `SELECT 1 FROM direct_conversation_participants
       WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, senderId],
    )
    if (!participant.rows[0]) throw new Error('DIRECT_CONVERSATION_FORBIDDEN')
    if (replyToMessageId) {
      const original = await client.query(
        `SELECT id FROM direct_messages WHERE id = $1 AND conversation_id = $2`,
        [replyToMessageId, conversationId],
      )
      if (!original.rows[0]) throw new Error('INVALID_DIRECT_REPLY_REFERENCE')
    }

    const inserted = await client.query(
      `INSERT INTO direct_messages
         (id, conversation_id, sender_id, client_message_id, text, reply_to_message_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (sender_id, client_message_id) DO NOTHING
       RETURNING id`,
      [id, conversationId, senderId, clientMessageId, text, replyToMessageId],
    )
    const created = Boolean(inserted.rows[0])
    let messageId = id
    if (!created) {
      const existing = await client.query(
        `SELECT id, conversation_id FROM direct_messages
         WHERE sender_id = $1 AND client_message_id = $2 FOR UPDATE`,
        [senderId, clientMessageId],
      )
      if (String(existing.rows[0]?.conversation_id).toLowerCase() !== String(conversationId).toLowerCase()) {
        throw new Error('DIRECT_MESSAGE_ID_CONFLICT')
      }
      messageId = existing.rows[0].id
    } else {
      if (attachment) {
        await client.query(
          `INSERT INTO direct_message_attachments
             (id, message_id, conversation_id, content_type, byte_size, content)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [attachmentId, id, conversationId, attachment.contentType, attachment.byteSize, attachment.content],
        )
      }
      await client.query(
        `UPDATE direct_conversations SET updated_at = now() WHERE id = $1`,
        [conversationId],
      )
    }
    const recipientResult = await client.query(
      `SELECT user_id FROM direct_conversation_participants
       WHERE conversation_id = $1 AND user_id <> $2`,
      [conversationId, senderId],
    )
    const message = await getDirectMessage(messageId, conversationId, client)
    return { message, created, recipientId: recipientResult.rows[0]?.user_id }
  }, database)
}

export async function deleteDirectMessage({ messageId, conversationId, senderId }, database = pool) {
  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT sender_id, deleted_at FROM direct_messages
       WHERE id = $1 AND conversation_id = $2 FOR UPDATE`,
      [messageId, conversationId],
    )
    const message = existing.rows[0]
    if (!message) return null
    if (String(message.sender_id).toLowerCase() !== String(senderId).toLowerCase()) {
      throw new Error('DIRECT_MESSAGE_FORBIDDEN')
    }
    if (!message.deleted_at) {
      await client.query(
        `UPDATE direct_messages SET deleted_at = now(), text = '', delivered_at = NULL, read_at = NULL
         WHERE id = $1 AND conversation_id = $2`,
        [messageId, conversationId],
      )
      await client.query(`DELETE FROM direct_message_attachments WHERE message_id = $1`, [messageId])
    }
    return getDirectMessage(messageId, conversationId, client)
  }, database)
}

export async function markDirectMessagesDelivered({ conversationId, userId }, database = pool) {
  const result = await database.query(
    `UPDATE direct_messages SET delivered_at = now()
     WHERE conversation_id = $1 AND sender_id <> $2
       AND delivered_at IS NULL AND deleted_at IS NULL
     RETURNING id, delivered_at`,
    [conversationId, userId],
  )
  return result.rows
}

export async function markDirectMessagesRead({ conversationId, userId }, database = pool) {
  const result = await database.query(
    `UPDATE direct_messages SET delivered_at = COALESCE(delivered_at, now()), read_at = now()
     WHERE conversation_id = $1 AND sender_id <> $2
       AND read_at IS NULL AND deleted_at IS NULL
     RETURNING id, delivered_at, read_at`,
    [conversationId, userId],
  )
  return result.rows
}

export async function getDirectMessageAttachment(attachmentId, userId, database = pool) {
  const result = await database.query(
    `SELECT a.id, a.content_type, a.content, a.byte_size
     FROM direct_message_attachments a
     JOIN direct_messages m ON m.id = a.message_id
     WHERE a.id = $1 AND m.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM direct_conversation_participants p
         WHERE p.conversation_id = a.conversation_id AND p.user_id = $2
       )`,
    [attachmentId, userId],
  )
  return result.rows[0] || null
}
