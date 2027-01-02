import Fastify from 'fastify'
import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { Server as SocketServer } from 'socket.io'
import { createHmac, randomUUID } from 'node:crypto'
import { config, demoMode, pool, state } from './db.js'
import { normalizeMobileNumber } from './mobileNumber.js'
import { GAME_COLORS, compareTotalWins, generateFairGameResult, rankCoinBalances } from './gameRules.js'
import { matchesOwnerEmail } from './ownerAccess.js'
import { countOnlineGroupMembers } from './groupPresenceRules.js'
import { allocateVoiceSeat, buildVoiceSnapshot, isVoiceSessionActive, pruneSpeakingUsers, removeSpeakingUser } from './voiceRoomRules.js'
import { isValidProfileAvatarDataUrl, MAX_PROFILE_AVATAR_BYTES } from './profileAvatar.js'
import { MAX_DIRECT_MESSAGE_IMAGE_BYTES, parseDirectMessageImageDataUrl } from './directMessageAttachments.js'
import {
  deleteAndroidDeviceTokens,
  getAllAndroidDeviceTokens,
  getAndroidDeviceTokenSummaryForUsername,
  getAndroidDeviceTokensForUser,
  registerAndroidDeviceToken,
  removeAndroidDeviceToken,
} from './androidDeviceTokens.js'
import { inspectFirebaseAdminInitialization, sendAndroidNotification } from './firebaseMessaging.js'
import { sendAndroidDirectMessageNotification } from './androidDirectMessageNotifications.js'
import { sendPendingAndroidGameResultNotifications } from './androidGameResultNotifications.js'
import { registerFcmRoutes } from './fcmRoutes.js'
import {
  createUser,
  createPrediction as createPersistentPrediction,
  createGroup as createPersistentGroup,
  createMessage as createPersistentMessage,
  deleteMessage as deletePersistentMessage,
  createDirectMessage as createPersistentDirectMessage,
  deleteDirectMessage as deletePersistentDirectMessage,
  getDirectConversation as getPersistentDirectConversation,
  getDirectConversations as getPersistentDirectConversations,
  getDirectMessage as getPersistentDirectMessage,
  getDirectMessageAttachment,
  getDirectMessages as getPersistentDirectMessages,
  getOrCreateDirectConversation as getOrCreatePersistentDirectConversation,
  isDirectConversationParticipant,
  markDirectMessagesDelivered,
  markDirectMessagesRead,
  followUser as followPersistentUser,
  getAdminCoinsDashboard as getPersistentAdminCoinsDashboard,
  getAdminCoinTransactions as getPersistentAdminCoinTransactions,
  getAdminCoinUser as getPersistentAdminCoinUser,
  getAdminCoinUsers as getPersistentAdminCoinUsers,
  getAdminStats as getPersistentAdminStats,
  getCurrentGameRound,
  getGameRoundHistory,
  getRoundColorStats,
  pauseGameRound as pausePersistentGameRound,
  resumeGameRound as resumePersistentGameRound,
  settleExpiredGameRound,
  getGameResult as getPersistentGameResult,
  getGameRound,
  getFollowStatus as getPersistentFollowStatus,
  getGameHistory,
  adjustWallet as adjustPersistentWallet,
  getNotifications as getPersistentNotifications,
  getPersistentLeaderboard,
  getDiamondActivityLeaderboard,
  getGroup as getPersistentGroup,
  getGroups as getPersistentGroups,
  getGroupIdsForUser as getPersistentGroupIdsForUser,
  getGroupMessages as getPersistentGroupMessages,
  isGroupMember as isPersistentGroupMember,
  claimVoiceSeat,
  getVoiceRoomSeats,
  getVoiceSeatSocket,
  joinGroup as joinPersistentGroup,
  markNotificationsRead as markPersistentNotificationsRead,
  releaseVoiceSeat,
  renewVoiceSeat,
  setVoiceSeatState,
  getWallet as getPersistentWallet,
  getDiamondWallet as getPersistentDiamondWallet,
  getWalletTransactions as getPersistentWalletTransactions,
  getMyProfile,
  getProfileByUsername,
  getUserById,
  getUserByLogin,
  mapUser,
  unfollowUser as unfollowPersistentUser,
  updateProfile,
} from './persistence.js'

const app = Fastify({ logger: true, trustProxy: 1 })
const corsOrigins = [...new Set([
  config.CLIENT_URL,
  'https://win-chat-frontend-pearl.vercel.app',
  'https://win-chat-frontend-beta.vercel.app',
  'https://win-chat-frontend.vercel.app',
  'https://win-chat-frontend-two.vercel.app',
  'http://localhost:5173',
  'https://localhost',
  'http://127.0.0.1:5173',
].filter((origin) => origin && origin !== '*'))]
const corsOptions = {
  origin: corsOrigins,
  credentials: true,
  methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'],
  exposedHeaders: ['Retry-After'],
}
await app.register(cors, corsOptions)
await app.register(cookie)
const io = new SocketServer(app.server, { cors: corsOptions })
pool?.on('error', (error) => {
  app.log.error({ code: error.code, message: error.message }, 'Unexpected PostgreSQL pool error')
})

const now = () => new Date().toISOString()
const isUuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const normalizeDirectUsername = (value) => String(value || '').trim().replace(/^@/, '').toLowerCase()
const hasOwnerFrame = (user) => matchesOwnerEmail(user?.email, config.OWNER_EMAIL)
const publicUser = (user) => ({ id: user.id, username: user.username, email: user.email, role: user.role, status: user.status, displayName: user.displayName, hasOwnerFrame: hasOwnerFrame(user) })
const demoPlayer = { name: 'Alex Morgan', username: '@alexm', coins: 1250, level: 18, currentXp: 720, wins: 142, gamesPlayed: 180 }
function getDemoDirectConversation(conversationId, userId) {
  const record = state.directConversations.find((item) => item.id === conversationId
    && (item.userAId === userId || item.userBId === userId))
  if (!record) return null
  const otherId = record.userAId === userId ? record.userBId : record.userAId
  const other = state.users.find((item) => item.id === otherId)
  if (!other) return null
  const otherProfile = state.profiles.find((item) => item.userId === otherId)
  const current = state.users.find((item) => item.id === userId)
  const currentProfile = state.profiles.find((item) => item.userId === userId)
  const otherUser = {
    id: other.id,
    username: normalizeDirectUsername(other.username),
    displayName: otherProfile?.displayName || other.displayName || other.username,
    avatarUrl: otherProfile?.avatarUrl || null,
  }
  const currentUserSummary = {
    id: userId,
    username: normalizeDirectUsername(current?.username),
    displayName: currentProfile?.displayName || current?.displayName || current?.username,
    avatarUrl: currentProfile?.avatarUrl || null,
  }
  const messages = state.directMessages
    .filter((message) => message.conversationId === conversationId)
    .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt))
  return {
    id: record.id,
    participants: [currentUserSummary, otherUser],
    otherUser,
    unreadCount: messages.filter((message) => (
      normalizeDirectUsername(message.recipientUsername) === currentUserSummary.username
      && !message.readAt && !message.deletedAt
    )).length,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastMessage: messages[messages.length - 1] || null,
  }
}
function getDemoDirectMessages(conversationId, { limit = 50, before } = {}) {
  const conversationMessages = state.directMessages.filter((message) => message.conversationId === conversationId)
  const cursor = before && isUuid(before)
    ? conversationMessages.find((message) => message.id === before)
    : null
  if (before && isUuid(before) && !cursor) return []
  const beforeTime = before && !cursor && !isUuid(before) ? new Date(before).getTime() : Infinity
  return conversationMessages
    .filter((message) => {
      if (cursor) {
        return new Date(message.createdAt) < new Date(cursor.createdAt)
          || (new Date(message.createdAt).getTime() === new Date(cursor.createdAt).getTime() && message.id < cursor.id)
      }
      return new Date(message.createdAt).getTime() < beforeTime
    })
    .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt) || left.id.localeCompare(right.id))
    .slice(-Math.max(1, Math.min(Number(limit) || 50, 100)))
}
function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, config.JWT_SECRET, { expiresIn: '7d' })
}
function getRequestToken(request) {
  const authorization = request.headers.authorization
  if (authorization) {
    const bearer = authorization.match(/^Bearer\s+(.+)$/i)
    return bearer ? { token: bearer[1].trim() } : { token: null, error: 'INVALID_TOKEN' }
  }
  return request.cookies.session ? { token: request.cookies.session } : { token: null, error: 'AUTH_REQUIRED' }
}
async function currentUser(request) {
  const { token, error: tokenError } = getRequestToken(request)
  if (!token) return { error: tokenError }
  let claims
  try {
    claims = jwt.verify(token, config.JWT_SECRET)
  } catch (error) {
    return { error: error.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN' }
  }
  const user = !demoMode
    ? await getUserById(claims.sub)
    : state.users.find((item) => item.id === claims.sub) || null
  return user ? { user } : { error: 'INVALID_TOKEN' }
}
async function requireAuth(request, reply) {
  const authentication = await currentUser(request)
  if (!authentication.user) {
    const messages = {
      AUTH_REQUIRED: 'Authentication required',
      TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
      INVALID_TOKEN: 'Your session is invalid. Please sign in again.',
    }
    return reply.code(401).send({
      success: false,
      error: { code: authentication.error, message: messages[authentication.error] },
    })
  }
  request.user = authentication.user
}
async function requireOwnerAdmin(request, reply) {
  await requireAuth(request, reply)
  if (reply.sent) return
  if (!matchesOwnerEmail(request.user.email, config.OWNER_EMAIL)) {
    return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Owner access required' } })
  }
}

registerFcmRoutes(app, {
  requireAuth,
  requireOwnerAdmin,
  databaseAvailable: () => !demoMode,
  tokenStore: {
    register: registerAndroidDeviceToken,
    remove: removeAndroidDeviceToken,
    getForUser: getAndroidDeviceTokensForUser,
    getSummaryForUsername: getAndroidDeviceTokenSummaryForUsername,
    getAll: getAllAndroidDeviceTokens,
  },
  inspectFirebaseAdmin: inspectFirebaseAdminInitialization,
  sendNotification: (tokens, notification) => sendAndroidNotification(tokens, notification, {
    deleteTokens: deleteAndroidDeviceTokens,
  }),
})

function seed() {
  if (state.users.length) return
  const id = 'demo-user-alex'
  const user = { id, username: demoPlayer.username, email: 'alex@example.com', passwordHash: bcrypt.hashSync('demo-password', 10), role: 'user', status: 'active', displayName: demoPlayer.name, wins: demoPlayer.wins, gamesPlayed: demoPlayer.gamesPlayed, createdAt: now() }
  state.users.push(user)
  state.profiles.push({ userId: id, displayName: demoPlayer.name, bio: '', avatarUrl: null, level: demoPlayer.level, experience: demoPlayer.currentXp })
  state.wallets.push({ userId: id, balance: demoPlayer.coins })
  state.groups.push({ id: 'demo-color-chasers', name: 'Color Chasers', icon: null, ownerId: id, visibility: 'public', memberCount: 128, createdAt: now() })
}
if (demoMode) seed()

function getDemoGroups(userId) {
  return state.groups.map((group) => {
    const canReadMessages = group.visibility === 'public'
      || group.members?.some((member) => member.userId === userId || member.id === userId)
    if (!canReadMessages) return group
    const latestMessage = state.messages.reduce((latest, message) => {
      if (message.groupId !== group.id) return latest
      return !latest || message.createdAt > latest.createdAt ? message : latest
    }, null)
    if (!latestMessage) return group
    return {
      ...group,
      latestMessage: {
        text: latestMessage.deletedAt ? 'This message was deleted' : latestMessage.text,
        senderName: latestMessage.senderName,
        createdAt: latestMessage.createdAt,
      },
    }
  })
}

function settleDemoRound(round) {
  if (!round || round.status !== 'active' || round.result || new Date(round.endTime) > new Date()) return null
  const result = generateFairGameResult(GAME_COLORS)
  round.status = 'completed'
  round.result = result
  round.resultGeneratedAt = now()
  for (const prediction of state.predictions) {
    if (prediction.roundId === round.id && prediction.status === 'pending') {
      prediction.status = prediction.selectedColor === result ? 'won' : 'lost'
    }
  }
  state.auditEvents.push({
    id: randomUUID(),
    actorId: null,
    action: 'game.round.result_generated',
    entityType: 'game_round',
    entityId: round.id,
    metadata: { result, algorithm: 'node:crypto.randomInt', colorCount: GAME_COLORS.length },
    createdAt: now(),
  })
  return round
}

function getDemoCurrentRound() {
  const previous = state.rounds.at(-1)
  settleDemoRound(previous)
  let round = state.rounds.slice().reverse().find((item) => item.status === 'active' || item.status === 'paused')
  if (round) return round
  const start = Date.now()
  round = {
    id: randomUUID(),
    roundNumber: (previous?.roundNumber || 2048) + 1,
    status: 'active',
    startTime: new Date(start).toISOString(),
    endTime: new Date(start + 42000).toISOString(),
    colors: GAME_COLORS,
    result: null,
    resultGeneratedAt: null,
    pausedAt: null,
  }
  state.rounds.push(round)
  return round
}

function getDemoRoundStatistics(round) {
  if (!round) return null
  const predictions = state.predictions.filter((item) => item.roundId === round.id)
  const totalSelections = predictions.length
  const colors = Object.fromEntries(GAME_COLORS.map((color) => {
    const matches = predictions.filter((item) => item.selectedColor === color)
    return [color, {
      players: new Set(matches.map((item) => item.userId)).size,
      selections: matches.length,
      percentage: totalSelections ? Number((matches.length * 100 / totalSelections).toFixed(1)) : 0,
    }]
  }))
  return {
    roundId: round.id,
    roundNumber: round.roundNumber,
    status: round.status,
    startTime: round.startTime,
    endTime: round.endTime,
    result: round.result || null,
    resultGeneratedAt: round.resultGeneratedAt || null,
    pausedAt: round.pausedAt || null,
    totalSelections,
    activePlayers: new Set(predictions.map((item) => item.userId)).size,
    colors,
  }
}

function getDemoRoundHistory({ limit, offset, status, from, to }) {
  const filtered = state.rounds
    .filter((round) => !status || round.status === status)
    .filter((round) => !from || new Date(round.startTime) >= new Date(from))
    .filter((round) => !to || new Date(round.startTime) < new Date(to))
    .sort((left, right) => right.roundNumber - left.roundNumber)
  return {
    items: filtered.slice(offset, offset + limit).map((round) => ({
      id: round.id,
      roundNumber: round.roundNumber,
      status: round.status,
      startTime: round.startTime,
      endTime: round.endTime,
      result: round.result || null,
      resultGeneratedAt: round.resultGeneratedAt || null,
      totalPlayers: new Set(state.predictions.filter((item) => item.roundId === round.id).map((item) => item.userId)).size,
    })),
    total: filtered.length,
  }
}

async function getOwnerDashboardSnapshot() {
  const round = demoMode ? getDemoCurrentRound() : await getCurrentGameRound(GAME_COLORS)
  const statistics = demoMode
    ? getDemoRoundStatistics(round)
    : await getRoundColorStats(round.id)
  return { currentRound: round, statistics }
}

async function publishOwnerDashboardUpdate() {
  try {
    const snapshot = await getOwnerDashboardSnapshot()
    io.to('admin:game').emit('admin.game.updated', snapshot)
  } catch (error) {
    app.log.error(error, 'Unable to publish game dashboard update')
  }
}

const demoVoiceSeats = []
const speakingUsers = new Map()
const voiceRoomName = (groupId) => `voice:${groupId}`
const voiceSeatLeaseMs = 45_000

function getVoiceIceServers(userId) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }]
  if (!config.TURN_URL || !config.TURN_SHARED_SECRET) return servers
  const expiry = Math.floor(Date.now() / 1000) + config.TURN_CREDENTIAL_TTL_SECONDS
  const username = `${expiry}:${userId}`
  const credential = createHmac('sha1', config.TURN_SHARED_SECRET).update(username).digest('base64')
  servers.push({ urls: config.TURN_URL.split(',').map((url) => url.trim()).filter(Boolean), username, credential })
  return servers
}

async function canJoinVoiceRoom(groupId, userId) {
  if (demoMode) {
    const group = state.groups.find((item) => item.id === groupId)
    return Boolean(group?.members?.some((member) => member.userId === userId || member.id === userId))
  }
  return isUuid(groupId) && isPersistentGroupMember(groupId, userId)
}

async function getUserGroupIds(userId) {
  if (!demoMode) return getPersistentGroupIdsForUser(userId)
  return state.groups
    .filter((group) => group.ownerId === userId
      || group.members?.some((member) => member.userId === userId || member.id === userId))
    .map((group) => group.id)
}

async function publishGroupPresence(groupId) {
  try {
    const sockets = await io.fetchSockets()
    io.to(`group:${groupId}`).emit('group.presence.updated', {
      groupId,
      onlineCount: countOnlineGroupMembers(groupId, sockets),
    })
  } catch (error) {
    app.log.error({ err: error, groupId }, 'Unable to publish group presence')
    io.to(`group:${groupId}`).emit('group.presence.error', { groupId })
  }
}

function pruneDemoSeats(groupId) {
  const timestamp = Date.now()
  for (let index = demoVoiceSeats.length - 1; index >= 0; index -= 1) {
    if (demoVoiceSeats[index].groupId === groupId && demoVoiceSeats[index].expiresAt <= timestamp) demoVoiceSeats.splice(index, 1)
  }
}

async function getVoiceSeats(groupId) {
  if (!demoMode) return getVoiceRoomSeats(groupId, undefined, config.OWNER_EMAIL)
  pruneDemoSeats(groupId)
  return Array.from({ length: 8 }, (_, index) => {
    const seatNumber = index + 1
    const seat = demoVoiceSeats.find((item) => item.groupId === groupId && item.seatNumber === seatNumber)
    if (!seat) return { seatNumber, userId: null, username: null, displayName: null, avatarUrl: null, muted: true, speaking: false }
    const user = state.users.find((item) => item.id === seat.userId)
    const profile = state.profiles.find((item) => item.userId === seat.userId)
    return {
      seatNumber,
      userId: seat.userId,
      username: user?.username || 'Player',
      displayName: profile?.displayName || user?.displayName || user?.username || 'Player',
      avatarUrl: profile?.avatarUrl || null,
      hasOwnerFrame: hasOwnerFrame(user),
      muted: seat.muted,
      speaking: Boolean(speakingUsers.get(groupId)?.has(seat.userId)),
    }
  })
}

async function getVoiceSnapshot(groupId) {
  const [seatRows, roomSockets] = await Promise.all([
    getVoiceSeats(groupId),
    io.in(voiceRoomName(groupId)).fetchSockets(),
  ])
  pruneSpeakingUsers(speakingUsers, groupId, new Set(
    seatRows.filter((seat) => seat.userId && !seat.muted).map((seat) => seat.userId),
  ))
  return buildVoiceSnapshot(seatRows, roomSockets, speakingUsers.get(groupId) || new Set())
}

async function publishVoiceSnapshot(groupId) {
  io.to(voiceRoomName(groupId)).emit('voice.room.updated', await getVoiceSnapshot(groupId))
}

async function claimSeat(groupId, userId, socketId, seatNumber) {
  if (!demoMode) return claimVoiceSeat({ groupId, userId, socketId, seatNumber })
  return allocateVoiceSeat(demoVoiceSeats, { groupId, userId, socketId, seatNumber, leaseMs: voiceSeatLeaseMs })
}

async function releaseSeat(groupId, userId, socketId) {
  if (!demoMode) return releaseVoiceSeat({ groupId, userId, socketId })
  const index = demoVoiceSeats.findIndex((seat) => seat.groupId === groupId && seat.userId === userId && seat.socketId === socketId)
  if (index < 0) return null
  return demoVoiceSeats.splice(index, 1)[0].seatNumber
}

async function ownSeat(groupId, userId, socketId) {
  if (!demoMode) return (await getVoiceSeatSocket({ groupId, userId })) === socketId
  pruneDemoSeats(groupId)
  return demoVoiceSeats.some((seat) => seat.groupId === groupId && seat.userId === userId && seat.socketId === socketId)
}

async function seatSocketId(groupId, userId) {
  if (!demoMode) return getVoiceSeatSocket({ groupId, userId })
  pruneDemoSeats(groupId)
  return demoVoiceSeats.find((seat) => seat.groupId === groupId && seat.userId === userId)?.socketId || null
}

async function updateSeatMute(groupId, userId, socketId, muted) {
  if (!demoMode) return setVoiceSeatState({ groupId, userId, socketId, muted })
  const seat = demoVoiceSeats.find((item) => item.groupId === groupId && item.userId === userId && item.socketId === socketId)
  if (!seat) return false
  seat.muted = muted
  seat.expiresAt = Date.now() + voiceSeatLeaseMs
  return true
}

async function renewSeat(groupId, userId, socketId) {
  if (!demoMode) return renewVoiceSeat({ groupId, userId, socketId })
  const seat = demoVoiceSeats.find((item) => item.groupId === groupId && item.userId === userId && item.socketId === socketId)
  if (!seat) return false
  seat.expiresAt = Date.now() + voiceSeatLeaseMs
  return true
}

function requireLiveVoiceSession(socket) {
  if (isVoiceSessionActive(socket.authExpiresAt)) return true
  socket.disconnect(true)
  return false
}

app.get('/health', async () => ({ success: true, data: { status: 'ok', database: demoMode ? 'demo-memory' : 'configured', timestamp: now() } }))
app.get('/ready', async (request, reply) => {
  if (demoMode) return { success: true, data: { status: 'ready', database: 'demo-memory' } }
  try {
    await pool.query('SELECT 1')
    return { success: true, data: { status: 'ready', database: 'available' } }
  } catch (error) {
    request.log.error({ code: error.code, message: error.message }, 'Database readiness check failed')
    return reply.code(503).send({
      success: false,
      error: { code: 'DATABASE_UNAVAILABLE', message: 'The database is temporarily unavailable.' },
    })
  }
})
app.post('/api/auth/register', async (request, reply) => {
  const { username, email, mobileNumber, password, displayName = username } = request.body || {}
  const registeringByMobile = typeof mobileNumber === 'string'
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || password.length < 8
    || (!registeringByMobile && (typeof email !== 'string' || !email.trim()))) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_INPUT', message: 'Username, an email address or mobile number, and an 8-character password are required' } })
  }
  if (registeringByMobile && email !== undefined) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_INPUT', message: 'Provide either an email address or a mobile number, not both' } })
  }
  const normalizedMobileNumber = registeringByMobile ? normalizeMobileNumber(mobileNumber) : null
  if (registeringByMobile && !normalizedMobileNumber) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_MOBILE_NUMBER', message: 'Enter a valid mobile number with 7 to 15 digits.' } })
  }
  const normalizedUsername = username.trim()
  const normalizedEmail = registeringByMobile ? null : email.trim().toLowerCase()
  const normalizedDisplayName = String(displayName).trim()
  const passwordHash = await bcrypt.hash(password, 12)
  if (!demoMode) {
    try {
      const created = await createUser({
        username: normalizedUsername,
        email: normalizedEmail,
        mobileNumber: normalizedMobileNumber,
        passwordHash,
        displayName: normalizedDisplayName || normalizedUsername,
      })
      return reply.code(201).send({ success: true, data: { user: created.user, token: issueToken(created.user) } })
    } catch (error) {
      if (error.code === '23505') {
        if (error.constraint?.includes('mobile_number')) {
          return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_MOBILE_NUMBER', message: 'This mobile number is already registered.' } })
        }
        if (error.constraint?.includes('username')) {
          return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_USERNAME', message: 'This username is already registered.' } })
        }
        return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_USER', message: 'Username or email already exists' } })
      }
      throw error
    }
  }
  const duplicateUsername = state.users.some((user) => user.username.toLowerCase() === normalizedUsername.toLowerCase())
  const duplicateIdentifier = state.users.some((user) => registeringByMobile
    ? user.mobileNumber === normalizedMobileNumber
    : user.email?.toLowerCase() === normalizedEmail)
  if (duplicateUsername) return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_USERNAME', message: 'This username is already registered.' } })
  if (duplicateIdentifier) {
    return registeringByMobile
      ? reply.code(409).send({ success: false, error: { code: 'DUPLICATE_MOBILE_NUMBER', message: 'This mobile number is already registered.' } })
      : reply.code(409).send({ success: false, error: { code: 'DUPLICATE_USER', message: 'Username or email already exists' } })
  }
  const user = { id: randomUUID(), username: normalizedUsername, email: normalizedEmail, mobileNumber: normalizedMobileNumber, passwordHash, role: 'user', status: 'active', displayName: normalizedDisplayName || normalizedUsername, wins: 0, gamesPlayed: 0, createdAt: now() }
  state.users.push(user); state.profiles.push({ userId: user.id, displayName: user.displayName, bio: '', avatarUrl: null, level: 1, experience: 0 }); state.wallets.push({ userId: user.id, balance: 0 })
  return reply.code(201).send({ success: true, data: { user: publicUser(user), token: issueToken(user) } })
})
app.post('/api/auth/login', async (request, reply) => {
  const username = typeof request.body?.username === 'string' ? request.body.username.trim() : ''
  const password = typeof request.body?.password === 'string' ? request.body.password : ''
  const mobileNumber = normalizeMobileNumber(username)
  const user = demoMode
    ? state.users.find((item) => item.username.toLowerCase() === username.toLowerCase()
      || item.email?.toLowerCase() === username.toLowerCase()
      || (mobileNumber && item.mobileNumber === mobileNumber))
    : await getUserByLogin(username || '')
  const passwordHash = user?.passwordHash || user?.password_hash
  if (!user || !(await bcrypt.compare(password, passwordHash || ''))) return reply.code(401).send({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' } })
  if (user.status !== 'active') return reply.code(403).send({ success: false, error: { code: 'ACCOUNT_DISABLED', message: 'Account is not active' } })
  const responseUser = demoMode ? publicUser(user) : mapUser(user)
  return { success: true, data: { user: responseUser, token: issueToken(responseUser) } }
})
app.post('/api/auth/logout', async (request, reply) => { reply.clearCookie('session', { path: '/' }); return { success: true, data: null } })
app.get('/api/users/me', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: { ...publicUser(request.user), isOwnerAdmin: matchesOwnerEmail(request.user.email, config.OWNER_EMAIL) },
}))
app.get('/api/users/me/profile', { preHandler: requireAuth }, async (request) => {
  const data = demoMode
    ? { user: publicUser(request.user), profile: state.profiles.find((item) => item.userId === request.user.id), wallet: state.wallets.find((item) => item.userId === request.user.id) }
    : await getMyProfile(request.user.id)
  return {
    success: true,
    data: data && { ...data, user: { ...data.user, hasOwnerFrame: hasOwnerFrame(request.user) } },
  }
})
app.get('/api/users/:username/profile', async (request, reply) => {
  if (!demoMode) {
    const profile = await getProfileByUsername(request.params.username, undefined, config.OWNER_EMAIL)
    if (!profile) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
    return { success: true, data: profile }
  }
  const user = state.users.find((item) => item.username.toLowerCase() === request.params.username.toLowerCase())
  if (!user) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
  const profile = state.profiles.find((item) => item.userId === user.id)
  return {
    success: true,
    data: {
      user: { id: user.id, username: user.username, displayName: user.displayName, hasOwnerFrame: hasOwnerFrame(user) },
      profile: {
        userId: user.id,
        displayName: profile?.displayName || user.displayName,
        bio: profile?.bio || '',
        avatarUrl: profile?.avatarUrl || null,
        level: profile?.level || 1,
        experience: profile?.experience || 0,
        followers: state.follows.filter((follow) => follow.followingId === user.id).length,
        following: state.follows.filter((follow) => follow.followerId === user.id).length,
      },
    },
  }
})
app.patch('/api/users/me', { preHandler: requireAuth }, async (request, reply) => {
  const { displayName, username, bio, avatarUrl } = request.body || {}
  if (avatarUrl !== undefined && !isValidProfileAvatarDataUrl(avatarUrl)) {
    return reply.code(400).send({
      success: false,
      error: {
        code: 'INVALID_AVATAR',
        message: `Profile photos must be valid PNG, JPEG, or WEBP images no larger than ${MAX_PROFILE_AVATAR_BYTES / 1024} KB.`,
      },
    })
  }
  if (!demoMode) {
    try {
      const updated = await updateProfile(request.user.id, { displayName, username, bio, avatarUrl })
      if (!updated) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
      if (avatarUrl !== undefined) io.emit('profile.avatar.updated', { userId: request.user.id, avatarUrl: updated.profile.avatarUrl })
      return { success: true, data: updated }
    } catch (error) {
      if (error.code === '23505') return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_USER', message: 'Username already exists' } })
      throw error
    }
  }
  if (displayName) request.user.displayName = displayName.trim()
  if (username) request.user.username = username.trim()
  const profile = state.profiles.find((item) => item.userId === request.user.id)
  if (bio !== undefined) profile.bio = String(bio)
  if (avatarUrl !== undefined) profile.avatarUrl = avatarUrl
  profile.displayName = request.user.displayName
  return { success: true, data: { user: publicUser(request.user), profile } }
})
app.post('/api/users/:id/follow', { preHandler: requireAuth }, async (request, reply) => {
  if (String(request.user.id).toLowerCase() === String(request.params.id).toLowerCase()) return reply.code(400).send({ success: false, error: { code: 'INVALID_FOLLOW', message: 'You cannot follow yourself' } })
  if (!demoMode && !isUuid(request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
  if (demoMode) {
    if (!state.users.some((user) => user.id === request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
    if (!state.follows.some((item) => item.followerId === request.user.id && item.followingId === request.params.id)) state.follows.push({ followerId: request.user.id, followingId: request.params.id, createdAt: now() })
  } else if (!await followPersistentUser(request.user.id, request.params.id)) {
    return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
  }
  return { success: true, data: { following: true } }
})
app.delete('/api/users/:id/follow', { preHandler: requireAuth }, async (request) => {
  if (demoMode) state.follows = state.follows.filter((item) => !(item.followerId === request.user.id && item.followingId === request.params.id))
  else if (isUuid(request.params.id)) await unfollowPersistentUser(request.user.id, request.params.id)
  return { success: true, data: { following: false } }
})
app.get('/api/users/:id/follow-status', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: {
    following: demoMode
      ? state.follows.some((item) => item.followerId === request.user.id && item.followingId === request.params.id)
      : isUuid(request.params.id) && await getPersistentFollowStatus(request.user.id, request.params.id),
  },
}))
app.get('/api/coin-packages', async () => ({ success: true, data: state.packages.filter((item) => item.isActive).sort((a, b) => a.displayOrder - b.displayOrder) }))
app.get('/api/wallet', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: demoMode
    ? state.wallets.find((wallet) => wallet.userId === request.user.id)
    : await getPersistentWallet(request.user.id),
}))
app.get('/api/diamonds/wallet', { preHandler: requireAuth }, async (request, reply) => {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  reply.header('Pragma', 'no-cache')
  reply.header('Expires', '0')
  if (demoMode) {
    return reply.code(503).send({
      success: false,
      error: { code: 'DATABASE_REQUIRED', message: 'A persistent database is required for Diamond wallets.' },
    })
  }
  const wallet = await getPersistentDiamondWallet(request.user.id)
  if (!wallet) {
    return reply.code(404).send({
      success: false,
      error: { code: 'DIAMOND_WALLET_NOT_FOUND', message: 'Your Diamond wallet is not available.' },
    })
  }
  return { success: true, data: wallet }
})
app.get('/api/wallet/transactions', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: demoMode
    ? state.transactions.filter((item) => item.userId === request.user.id)
    : await getPersistentWalletTransactions(request.user.id),
}))
function adjustWallet(userId, amount, type, description, referenceId = null) { const wallet = state.wallets.find((item) => item.userId === userId); if (!wallet || wallet.balance + amount < 0) throw new Error('INSUFFICIENT_COINS'); const before = wallet.balance; wallet.balance += amount; state.transactions.push({ id: randomUUID(), userId, type, amount, balanceBefore: before, balanceAfter: wallet.balance, description, referenceId, createdAt: now() }); return wallet }

const maxCoinBalance = 2_147_483_647
function getDemoCoinUser(user) {
  const profile = state.profiles.find((item) => item.userId === user.id)
  const wallet = state.wallets.find((item) => item.userId === user.id)
  return {
    id: user.id,
    username: user.username,
    fullName: profile?.displayName || user.displayName || user.username,
    balance: wallet?.balance || 0,
    status: user.status,
  }
}
function getDemoAdminCoinDashboard() {
  const adjustments = state.transactions.filter((item) => item.type === 'ADMIN_ADJUSTMENT')
  return {
    registeredUsers: state.users.length,
    totalCoinsHeld: state.wallets.reduce((sum, wallet) => sum + wallet.balance, 0),
    totalAdminCredited: adjustments.reduce((sum, item) => sum + Math.max(item.amount, 0), 0),
    totalAdminDeducted: adjustments.reduce((sum, item) => sum + Math.max(-item.amount, 0), 0),
    adminAdjustments: adjustments.length,
  }
}
function getDemoAdminCoinUsers({ search, limit, offset }) {
  const query = search.trim().toLowerCase()
  const filtered = state.users
    .filter((user) => !query || user.id.toLowerCase().includes(query) || user.username.toLowerCase().includes(query))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id))
  return { items: filtered.slice(offset, offset + limit).map(getDemoCoinUser), total: filtered.length, limit, offset }
}
function getDemoAdminCoinUser(identifier) {
  const normalized = identifier.toLowerCase()
  const user = state.users.find((item) => item.id.toLowerCase() === normalized || item.username.toLowerCase() === normalized)
  return user ? getDemoCoinUser(user) : null
}
function getDemoAdminCoinTransactions({ userId, type, from, to, limit, offset }) {
  const filtered = state.transactions
    .filter((item) => !userId || item.userId === userId)
    .filter((item) => type === 'all' || (type === 'credit' ? item.amount > 0 : item.amount < 0))
    .filter((item) => !from || new Date(item.createdAt) >= new Date(from))
    .filter((item) => !to || new Date(item.createdAt) < new Date(to))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
  return {
    items: filtered.slice(offset, offset + limit).map((item) => ({
      id: item.id,
      userId: item.userId,
      username: state.users.find((user) => user.id === item.userId)?.username || '',
      type: item.amount > 0 ? 'CREDIT' : 'DEBIT',
      amount: Math.abs(item.amount),
      previousBalance: item.balanceBefore,
      newBalance: item.balanceAfter,
      adminId: item.type === 'ADMIN_ADJUSTMENT' ? item.referenceId || null : null,
      reason: item.description || '',
      createdAt: item.createdAt,
    })),
    total: filtered.length,
    limit,
    offset,
  }
}
function validateCoinListQuery(query, reply) {
  const limit = Number(query.limit ?? 20)
  const offset = Number(query.offset ?? 0)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isInteger(offset) || offset < 0
    || (query.search && String(query.search).length > 120)
    || (query.userId && String(query.userId).length > 120)
    || (query.type && !['all', 'credit', 'debit'].includes(query.type))
    || (query.from && !Number.isFinite(Date.parse(query.from)))
    || (query.to && !Number.isFinite(Date.parse(query.to)))) {
    reply.code(400).send({ success: false, error: { code: 'INVALID_FILTER', message: 'Coins filters are invalid' } })
    return null
  }
  return { limit, offset }
}
function validateAdminAdjustment(body, { signed = false } = {}) {
  const userId = String(body?.userId || '').trim()
  const amount = Number(body?.amount)
  const reason = String(body?.reason || '').trim()
  const idempotencyKey = String(body?.idempotencyKey || '').trim()
  if (!userId || userId.length > 120) throw new Error('INVALID_COIN_ADJUSTMENT')
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > maxCoinBalance || (!signed && amount < 1)) {
    throw new Error('INVALID_COIN_ADJUSTMENT')
  }
  if (reason.length < 3 || reason.length > 300) throw new Error('INVALID_ADJUSTMENT_REASON')
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) throw new Error('INVALID_IDEMPOTENCY_KEY')
  return { userId, amount, reason, idempotencyKey }
}
function applyDemoAdminCoinAdjustment(userId, amount, reason, idempotencyKey, actorId) {
  const referenceType = 'admin_adjustment'
  const referenceId = actorId
  const existing = state.transactions.find((item) => item.idempotencyKey === idempotencyKey)
  if (existing) {
    if (existing.userId !== userId
      || existing.type !== 'ADMIN_ADJUSTMENT'
      || existing.amount !== amount
      || existing.description !== reason
      || existing.referenceType !== referenceType
      || existing.referenceId !== referenceId) {
      throw new Error('IDEMPOTENCY_CONFLICT')
    }
    const wallet = state.wallets.find((item) => item.userId === userId)
    if (!wallet) throw new Error('WALLET_NOT_FOUND')
    return { wallet, transaction: existing, duplicate: true }
  }
  const wallet = state.wallets.find((item) => item.userId === userId)
  if (!wallet) throw new Error('WALLET_NOT_FOUND')
  if (wallet.balance + amount < 0) throw new Error('INSUFFICIENT_COINS')
  if (wallet.balance + amount > maxCoinBalance) throw new Error('BALANCE_LIMIT_EXCEEDED')
  const balanceBefore = wallet.balance
  wallet.balance += amount
  const transaction = {
    id: randomUUID(),
    userId,
    type: 'ADMIN_ADJUSTMENT',
    amount,
    balanceBefore,
    balanceAfter: wallet.balance,
    referenceType,
    referenceId,
    description: reason,
    idempotencyKey,
    createdAt: now(),
  }
  state.transactions.push(transaction)
  state.auditEvents.push({
    id: randomUUID(),
    actorId,
    action: 'admin.wallet.adjusted',
    entityType: 'user_wallet',
    entityId: userId,
    metadata: { amount, type: 'ADMIN_ADJUSTMENT', reason, transactionId: transaction.id },
    createdAt: now(),
  })
  return { wallet, transaction, duplicate: false }
}
async function applyAdminCoinAdjustment(request, reply, amount, { legacy = false, direction = 'credit' } = {}) {
  let input
  try {
    input = validateAdminAdjustment({ ...request.body, amount }, { signed: legacy })
  } catch (error) {
    const messages = {
      INVALID_COIN_ADJUSTMENT: 'User and a valid positive integer coin amount are required',
      INVALID_ADJUSTMENT_REASON: 'A reason of 3-300 characters is required',
      INVALID_IDEMPOTENCY_KEY: 'A valid idempotency key is required',
    }
    return reply.code(400).send({ success: false, error: { code: error.message, message: messages[error.message] || 'Wallet adjustment is invalid' } })
  }
  try {
    const signedAmount = legacy ? input.amount : direction === 'debit' ? -input.amount : input.amount
    const result = demoMode
      ? applyDemoAdminCoinAdjustment(input.userId, signedAmount, input.reason, input.idempotencyKey, request.user.id)
      : await adjustPersistentWallet(input.userId, {
        amount: signedAmount,
        type: 'ADMIN_ADJUSTMENT',
        description: input.reason,
        referenceType: 'admin_adjustment',
        referenceId: request.user.id,
        idempotencyKey: input.idempotencyKey,
        actorId: request.user.id,
      })
    if (legacy) return reply.send({ success: true, data: result.wallet })
    return reply.code(result.duplicate ? 200 : 201).send({
      success: true,
      data: { wallet: result.wallet, transaction: result.transaction, duplicate: result.duplicate },
    })
  } catch (error) {
    const errors = {
      WALLET_NOT_FOUND: [404, 'User wallet not found'],
      INSUFFICIENT_COINS: [409, 'The wallet does not have enough coins'],
      BALANCE_LIMIT_EXCEEDED: [409, 'The resulting wallet balance exceeds the supported limit'],
      IDEMPOTENCY_CONFLICT: [409, 'This idempotency key was already used for a different adjustment'],
    }
    const knownError = errors[error.message]
      || (error.code === '23505' && error.constraint?.includes('idempotency') ? [409, 'This idempotency key was already used'] : null)
    if (!knownError) throw error
    return reply.code(knownError[0]).send({ success: false, error: { code: error.message, message: knownError[1] } })
  }
}

app.get('/api/admin/coins/dashboard', { preHandler: requireOwnerAdmin }, async () => ({
  success: true,
  data: demoMode ? getDemoAdminCoinDashboard() : await getPersistentAdminCoinsDashboard(),
}))
app.get('/api/admin/coins/users', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const pagination = validateCoinListQuery(request.query, reply)
  if (!pagination) return
  const options = { ...pagination, search: String(request.query.search || '') }
  return {
    success: true,
    data: demoMode ? getDemoAdminCoinUsers(options) : await getPersistentAdminCoinUsers(options),
  }
})
app.get('/api/admin/coins/users/:identifier', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const identifier = String(request.params.identifier || '').trim()
  if (!identifier || identifier.length > 120) return reply.code(400).send({ success: false, error: { code: 'INVALID_USER', message: 'A valid user ID or username is required' } })
  const user = demoMode ? getDemoAdminCoinUser(identifier) : await getPersistentAdminCoinUser(identifier)
  if (!user) return reply.code(404).send({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found' } })
  return { success: true, data: user }
})
app.get('/api/admin/coins/transactions', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const pagination = validateCoinListQuery(request.query, reply)
  if (!pagination) return
  const options = {
    ...pagination,
    userId: String(request.query.userId || ''),
    type: request.query.type || 'all',
    from: request.query.from || null,
    to: request.query.to || null,
  }
  return {
    success: true,
    data: demoMode ? getDemoAdminCoinTransactions(options) : await getPersistentAdminCoinTransactions(options),
  }
})
app.post('/api/admin/coins/credit', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const amount = Number(request.body?.amount)
  return applyAdminCoinAdjustment(request, reply, amount)
})
app.post('/api/admin/coins/debit', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const amount = Number(request.body?.amount)
  return applyAdminCoinAdjustment(request, reply, amount, { direction: 'debit' })
})
app.post('/api/admin/wallet-adjustments', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  return applyAdminCoinAdjustment(request, reply, Number(request.body?.amount), { legacy: true })
})
app.get('/api/direct-conversations', { preHandler: requireAuth }, async (request) => {
  const conversations = demoMode
    ? state.directConversations
      .filter((item) => item.userAId === request.user.id || item.userBId === request.user.id)
      .map((item) => getDemoDirectConversation(item.id, request.user.id))
      .filter(Boolean)
      .sort((left, right) => new Date(right.lastMessage?.createdAt || right.createdAt) - new Date(left.lastMessage?.createdAt || left.createdAt))
    : await getPersistentDirectConversations(request.user.id)
  return { success: true, data: conversations }
})
app.post('/api/direct-conversations', { preHandler: requireAuth }, async (request, reply) => {
  const recipientUsername = normalizeDirectUsername(
    request.body?.recipientUsername || request.body?.recipient?.username,
  )
  if (!recipientUsername || recipientUsername.length > 64) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_RECIPIENT', message: 'A valid recipient username is required' } })
  }
  if (recipientUsername === normalizeDirectUsername(request.user.username)) {
    return reply.code(400).send({ success: false, error: { code: 'DIRECT_SELF_MESSAGING', message: 'You cannot start a personal conversation with yourself' } })
  }

  let result
  if (demoMode) {
    const recipient = state.users.find((item) => (
      normalizeDirectUsername(item.username) === recipientUsername && item.status === 'active'
    ))
    if (!recipient) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
    const [userAId, userBId] = [request.user.id, recipient.id].sort()
    let conversation = state.directConversations.find((item) => item.userAId === userAId && item.userBId === userBId)
    const created = !conversation
    if (!conversation) {
      conversation = { id: randomUUID(), userAId, userBId, createdAt: now(), updatedAt: now() }
      state.directConversations.push(conversation)
    }
    result = { conversation: getDemoDirectConversation(conversation.id, request.user.id), created }
  } else {
    try {
      result = await getOrCreatePersistentDirectConversation({ userId: request.user.id, recipientUsername })
    } catch (error) {
      if (error.message === 'DIRECT_SELF_MESSAGING') {
        return reply.code(400).send({ success: false, error: { code: 'DIRECT_SELF_MESSAGING', message: 'You cannot start a personal conversation with yourself' } })
      }
      throw error
    }
    if (!result) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'User not found' } })
  }
  if (result.created) {
    for (const participant of result.conversation.participants) {
      io.to(`direct:user:${participant.id}`).emit('conversation.updated', { conversationId: result.conversation.id })
    }
  }
  return reply.code(result.created ? 201 : 200).send({ success: true, data: result.conversation })
})
app.get('/api/direct-conversations/:conversationId', { preHandler: requireAuth }, async (request, reply) => {
  const { conversationId } = request.params
  if (!isUuid(conversationId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal conversation not found' } })
  const conversation = demoMode
    ? getDemoDirectConversation(conversationId, request.user.id)
    : await getPersistentDirectConversation(conversationId, request.user.id)
  if (!conversation) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal conversation not found' } })
  return { success: true, data: conversation }
})
app.get('/api/direct-conversations/:conversationId/messages', { preHandler: requireAuth }, async (request, reply) => {
  const { conversationId } = request.params
  if (!isUuid(conversationId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal conversation not found' } })
  const conversation = demoMode
    ? getDemoDirectConversation(conversationId, request.user.id)
    : await getPersistentDirectConversation(conversationId, request.user.id)
  if (!conversation) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })
  const limit = Number.parseInt(request.query.limit, 10) || 50
  const before = typeof request.query.before === 'string'
    && (isUuid(request.query.before) || !Number.isNaN(Date.parse(request.query.before)))
    ? request.query.before
    : undefined
  let messages
  if (demoMode) {
    const deliveredAt = now()
    for (const message of state.directMessages) {
      if (message.conversationId === conversationId
        && normalizeDirectUsername(message.recipientUsername) === normalizeDirectUsername(request.user.username)
        && !message.deliveredAt && !message.deletedAt) {
        message.deliveredAt = deliveredAt
        message.deliveryStatus = 'delivered'
        io.to(`direct:${conversationId}`).emit('message.delivered', {
          conversationId, messageId: message.id, userId: request.user.id, deliveredAt,
        })
      }
    }
    messages = getDemoDirectMessages(conversationId, { limit, before })
  } else {
    const delivered = await markDirectMessagesDelivered({ conversationId, userId: request.user.id })
    for (const receipt of delivered) {
      io.to(`direct:${conversationId}`).emit('message.delivered', {
        conversationId,
        messageId: receipt.id,
        userId: request.user.id,
        deliveredAt: receipt.delivered_at,
      })
    }
    messages = await getPersistentDirectMessages(conversationId, { limit, before })
  }
  return { success: true, data: messages }
})
app.post('/api/direct-conversations/:conversationId/messages', {
  preHandler: requireAuth,
  bodyLimit: 1_500_000,
}, async (request, reply) => {
  const { conversationId } = request.params
  if (!isUuid(conversationId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal conversation not found' } })
  const conversation = demoMode
    ? getDemoDirectConversation(conversationId, request.user.id)
    : await getPersistentDirectConversation(conversationId, request.user.id)
  if (!conversation) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })

  const text = typeof request.body?.text === 'string' ? request.body.text.trim() : ''
  const imageDataUrl = request.body?.imageDataUrl ?? null
  const attachment = imageDataUrl === null ? null : parseDirectMessageImageDataUrl(imageDataUrl)
  if (imageDataUrl !== null && !attachment) {
    return reply.code(400).send({
      success: false,
      error: {
        code: 'INVALID_ATTACHMENT',
        message: `Choose a valid PNG, JPEG, or WEBP image no larger than ${MAX_DIRECT_MESSAGE_IMAGE_BYTES / 1024} KB.`,
      },
    })
  }
  if ((!text && !attachment) || text.length > 2000) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_MESSAGE', message: 'Message must contain text or an image and text cannot exceed 2000 characters' } })
  }
  const clientMessageId = request.body?.clientMessageId || randomUUID()
  if (!isUuid(clientMessageId)) return reply.code(400).send({ success: false, error: { code: 'INVALID_MESSAGE_ID', message: 'Client message ID must be a UUID' } })
  const replyToMessageId = request.body?.replyTo?.id || request.body?.replyToMessageId || null
  if (replyToMessageId && !isUuid(replyToMessageId)) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target is invalid' } })
  }

  let message
  let recipientId
  let created
  if (demoMode) {
    if (replyToMessageId && !state.directMessages.some((item) => (
      item.id === replyToMessageId && item.conversationId === conversationId
    ))) {
      return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target must be in this conversation' } })
    }
    const existing = state.directMessages.find((item) => (
      item.clientMessageId === clientMessageId && item.senderId === request.user.id
    ))
    if (existing && existing.conversationId !== conversationId) {
      return reply.code(409).send({ success: false, error: { code: 'MESSAGE_ID_CONFLICT', message: 'Client message ID is already in use' } })
    }
    if (existing) {
      message = existing
      created = false
    } else {
      const currentUsername = normalizeDirectUsername(request.user.username)
      recipientId = conversation.participants.find((participant) => participant.id !== request.user.id)?.id
      const recipient = state.users.find((item) => item.id === recipientId)
      const replyMessage = replyToMessageId
        ? state.directMessages.find((item) => item.id === replyToMessageId && item.conversationId === conversationId)
        : null
      const replyDeletedAt = replyMessage?.deletedAt || null
      message = {
        id: randomUUID(),
        clientMessageId,
        attachmentId: attachment ? randomUUID() : null,
        conversationId,
        senderId: request.user.id,
        senderUsername: currentUsername,
        senderName: request.user.displayName || currentUsername,
        recipientUsername: normalizeDirectUsername(recipient?.username),
        text,
        imageDataUrl: attachment ? imageDataUrl : null,
        attachmentType: attachment ? 'image' : null,
        createdAt: now(),
        deliveredAt: null,
        readAt: null,
        deliveryStatus: 'sent',
        deletedAt: null,
        replyTo: replyMessage ? {
          id: replyMessage.id,
          senderName: replyMessage.senderName,
          text: replyDeletedAt ? 'This message was deleted' : replyMessage.text,
          imageDataUrl: replyDeletedAt ? null : replyMessage.imageDataUrl,
          deletedAt: replyDeletedAt,
        } : null,
      }
      state.directMessages.push(message)
      const conversationRecord = state.directConversations.find((item) => item.id === conversationId)
      conversationRecord.updatedAt = message.createdAt
      created = true
    }
  } else {
    if (replyToMessageId && !(await getPersistentDirectMessage(replyToMessageId, conversationId))) {
      return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target must be in this conversation' } })
    }
    try {
      const result = await createPersistentDirectMessage({
        conversationId,
        senderId: request.user.id,
        clientMessageId,
        text,
        replyToMessageId,
        attachment,
      })
      message = result.message
      recipientId = result.recipientId
      created = result.created
    } catch (error) {
      if (error.message === 'DIRECT_CONVERSATION_FORBIDDEN') {
        return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })
      }
      if (error.message === 'INVALID_DIRECT_REPLY_REFERENCE') {
        return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target must be in this conversation' } })
      }
      if (error.message === 'DIRECT_MESSAGE_ID_CONFLICT') {
        return reply.code(409).send({ success: false, error: { code: 'MESSAGE_ID_CONFLICT', message: 'Client message ID is already in use' } })
      }
      throw error
    }
  }

  if (created) {
    const recipientConnected = (await io.in(`direct:user:${recipientId}`).fetchSockets())
      .some((socket) => socket.rooms.has(`direct:${conversationId}`))
    let deliveredAt = null
    if (recipientConnected) {
      if (demoMode) {
        deliveredAt = now()
        message.deliveredAt = deliveredAt
        message.deliveryStatus = 'delivered'
      } else {
        const receipts = await markDirectMessagesDelivered({ conversationId, userId: recipientId })
        const receipt = receipts.find((item) => item.id === message.id)
        deliveredAt = receipt?.delivered_at || null
        if (deliveredAt) message = await getPersistentDirectMessage(message.id, conversationId)
      }
    }
    io.to(`direct:${conversationId}`).emit('message.created', message)
    if (deliveredAt) {
      io.to(`direct:${conversationId}`).emit('message.delivered', {
        conversationId, messageId: message.id, userId: recipientId, deliveredAt,
      })
    }
    for (const participant of conversation.participants) {
      io.to(`direct:user:${participant.id}`).emit('conversation.updated', { conversationId })
    }
    if (!demoMode && recipientId) {
      void sendAndroidDirectMessageNotification({
        senderId: request.user.id,
        recipientId,
        conversationId,
        message,
        senderName: request.user.displayName || request.user.username,
      })
    }
  }
  return reply.code(created ? 201 : 200).send({ success: true, data: message })
})
app.delete('/api/direct-conversations/:conversationId/messages/:messageId', { preHandler: requireAuth }, async (request, reply) => {
  const { conversationId, messageId } = request.params
  if (!isUuid(conversationId) || !isUuid(messageId)) {
    return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal message not found' } })
  }
  const conversation = demoMode
    ? getDemoDirectConversation(conversationId, request.user.id)
    : await getPersistentDirectConversation(conversationId, request.user.id)
  if (!conversation) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })

  let message
  if (demoMode) {
    message = state.directMessages.find((item) => item.id === messageId && item.conversationId === conversationId)
    if (!message) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal message not found' } })
    if (message.senderId !== request.user.id) {
      return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'You can only delete your own personal messages' } })
    }
    if (!message.deletedAt) {
      message.text = ''
      message.imageDataUrl = null
      message.deletedAt = now()
      for (const reply of state.directMessages) {
        if (reply.replyTo?.id === message.id) {
          reply.replyTo.text = 'This message was deleted'
          reply.replyTo.imageDataUrl = null
          reply.replyTo.deletedAt = message.deletedAt
        }
      }
    }
  } else {
    try {
      message = await deletePersistentDirectMessage({ messageId, conversationId, senderId: request.user.id })
    } catch (error) {
      if (error.message === 'DIRECT_MESSAGE_FORBIDDEN') {
        return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'You can only delete your own personal messages' } })
      }
      throw error
    }
    if (!message) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal message not found' } })
  }
  io.to(`direct:${conversationId}`).emit('message.deleted', message)
  for (const participant of conversation.participants) {
    io.to(`direct:user:${participant.id}`).emit('conversation.updated', { conversationId })
  }
  return { success: true, data: message }
})
app.post('/api/direct-conversations/:conversationId/read', { preHandler: requireAuth }, async (request, reply) => {
  const { conversationId } = request.params
  if (!isUuid(conversationId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Personal conversation not found' } })
  const conversation = demoMode
    ? getDemoDirectConversation(conversationId, request.user.id)
    : await getPersistentDirectConversation(conversationId, request.user.id)
  if (!conversation) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })

  if (demoMode) {
    const readAt = now()
    for (const message of state.directMessages) {
      if (message.conversationId === conversationId
        && normalizeDirectUsername(message.recipientUsername) === normalizeDirectUsername(request.user.username)
        && !message.readAt && !message.deletedAt) {
        message.deliveredAt ||= readAt
        message.readAt = readAt
        message.deliveryStatus = 'read'
        io.to(`direct:${conversationId}`).emit('message.read', {
          conversationId,
          messageId: message.id,
          userId: request.user.id,
          deliveredAt: message.deliveredAt,
          readAt,
        })
      }
    }
  } else {
    const receipts = await markDirectMessagesRead({ conversationId, userId: request.user.id })
    for (const receipt of receipts) {
      io.to(`direct:${conversationId}`).emit('message.read', {
        conversationId,
        messageId: receipt.id,
        userId: request.user.id,
        deliveredAt: receipt.delivered_at,
        readAt: receipt.read_at,
      })
    }
  }
  const messages = demoMode
    ? getDemoDirectMessages(conversationId, { limit: 100 })
    : await getPersistentDirectMessages(conversationId, { limit: 100 })
  for (const participant of conversation.participants) {
    io.to(`direct:user:${participant.id}`).emit('conversation.updated', { conversationId })
  }
  return { success: true, data: messages }
})
app.get('/api/direct-message-attachments/:attachmentId', { preHandler: requireAuth }, async (request, reply) => {
  const { attachmentId } = request.params
  if (!isUuid(attachmentId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Image not found' } })
  let attachment
  if (demoMode) {
    const message = state.directMessages.find((item) => item.attachmentId === attachmentId && !item.deletedAt)
    const conversation = message && getDemoDirectConversation(message.conversationId, request.user.id)
    if (message && conversation) {
      const parsed = parseDirectMessageImageDataUrl(message.imageDataUrl)
      if (parsed) attachment = { content_type: parsed.contentType, content: parsed.content }
    }
  } else {
    attachment = await getDirectMessageAttachment(attachmentId, request.user.id)
  }
  if (!attachment) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Image not found' } })
  reply.header('Content-Type', attachment.content_type)
  reply.header('Cache-Control', 'private, no-store')
  reply.header('X-Content-Type-Options', 'nosniff')
  return reply.send(attachment.content)
})
app.get('/api/groups', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: demoMode ? getDemoGroups(request.user.id) : await getPersistentGroups(pool, request.user.id),
}))
app.post('/api/groups', { preHandler: requireAuth }, async (request, reply) => {
  const name = String(request.body?.name || '').trim()
  if (!name) return reply.code(400).send({ success: false, error: { code: 'INVALID_GROUP', message: 'Group name is required' } })
  const groupData = {
    id: randomUUID(),
    name,
    icon: request.body.icon || null,
    ownerId: request.user.id,
    members: [{ userId: request.user.id }],
    visibility: request.body.visibility || 'public',
    memberCount: 1,
    createdAt: now(),
  }
  const group = demoMode
    ? (state.groups.unshift(groupData), groupData)
    : await createPersistentGroup(groupData)
  return reply.code(201).send({ success: true, data: group })
})
app.post('/api/groups/:id/join', { preHandler: requireAuth }, async (request, reply) => {
  if (demoMode) {
    const group = state.groups.find((item) => item.id === request.params.id)
    if (!group) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    if (group.visibility !== 'public') return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'This group cannot be joined' } })
    if (!Array.isArray(group.members)) group.members = []
    const alreadyMember = group.members.some((member) => member.userId === request.user.id || member.id === request.user.id)
    if (!alreadyMember) {
      group.members.push({ userId: request.user.id })
      group.memberCount = Number(group.memberCount || 0) + 1
    }
    return { success: true, data: { groupId: group.id, joined: !alreadyMember, memberCount: group.memberCount } }
  }
  if (!isUuid(request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
  try {
    const result = await joinPersistentGroup(request.params.id, request.user.id)
    if (!result) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    return { success: true, data: result }
  } catch (error) {
    if (error.message === 'GROUP_NOT_JOINABLE') return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'This group cannot be joined' } })
    throw error
  }
})
app.get('/api/groups/:id', { preHandler: requireAuth }, async (request, reply) => {
  const group = demoMode
    ? state.groups.find((item) => item.id === request.params.id)
    : isUuid(request.params.id)
      ? await getPersistentGroup(request.params.id)
      : null
  if (!group) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
  return { success: true, data: group }
})
app.get('/api/groups/:id/messages', { preHandler: requireAuth }, async (request, reply) => {
  if (demoMode) {
    const group = state.groups.find((item) => item.id === request.params.id)
    if (!group) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    if (!group.members?.some((member) => member.userId === request.user.id || member.id === request.user.id)) {
      return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
    }
    return {
      success: true,
      data: state.messages.filter((item) => item.groupId === request.params.id).map((message) => {
        if (!message.replyToMessageId) return message
        const original = state.messages.find((item) => item.id === message.replyToMessageId && item.groupId === request.params.id)
        if (!original) return message
        return {
          ...message,
          replyTo: {
            id: original.id,
            senderName: original.senderName,
            text: original.deletedAt ? 'This message was deleted' : original.text,
            emoji: original.deletedAt ? null : original.emoji || null,
            deletedAt: original.deletedAt || null,
          },
        }
      }),
    }
  }
  if (!isUuid(request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
  if (!await getPersistentGroup(request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
  if (!await isPersistentGroupMember(request.params.id, request.user.id)) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
  return { success: true, data: await getPersistentGroupMessages(request.params.id) }
})
app.post('/api/groups/:id/messages', { preHandler: requireAuth }, async (request, reply) => {
  const text = String(request.body?.text || '').trim()
  if (!text || text.length > 2000) return reply.code(400).send({ success: false, error: { code: 'INVALID_MESSAGE', message: 'Message must be 1-2000 characters' } })
  const replyToMessageId = request.body?.replyToMessageId || null
  const clientMessageId = request.body?.clientMessageId || null
  if (clientMessageId && !isUuid(clientMessageId)) return reply.code(400).send({ success: false, error: { code: 'INVALID_MESSAGE_ID', message: 'Client message ID must be a UUID' } })
  let created = true
  if (!demoMode) {
    if (!isUuid(request.params.id) || !await getPersistentGroup(request.params.id)) {
      return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    }
    if (!await isPersistentGroupMember(request.params.id, request.user.id)) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
    if (replyToMessageId && !isUuid(replyToMessageId)) return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target is invalid' } })
    let message
    try {
      const result = await createPersistentMessage({
        id: clientMessageId || randomUUID(),
        groupId: request.params.id,
        senderId: request.user.id,
        text,
        emoji: request.body?.emoji || null,
        replyToMessageId,
      })
      message = result.message
      created = result.created
      if (created) io.to(`group:${request.params.id}`).emit('message.created', message)
    } catch (error) {
      if (error.message === 'INVALID_REPLY_REFERENCE') return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target must be in this chat' } })
      if (error.message === 'MESSAGE_ID_CONFLICT') return reply.code(409).send({ success: false, error: { code: 'MESSAGE_ID_CONFLICT', message: 'Client message ID is already in use' } })
      throw error
    }
    return reply.code(created ? 201 : 200).send({ success: true, data: message })
  }
  const group = state.groups.find((item) => item.id === request.params.id)
  if (!group) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
  if (!group.members?.some((member) => member.userId === request.user.id || member.id === request.user.id)) {
    return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
  }
  if (clientMessageId) {
    const existing = state.messages.find((item) => item.id === clientMessageId)
    if (existing) {
      if (existing.groupId !== request.params.id || existing.senderId !== request.user.id) {
        return reply.code(409).send({ success: false, error: { code: 'MESSAGE_ID_CONFLICT', message: 'Client message ID is already in use' } })
      }
      return reply.send({ success: true, data: existing })
    }
  }
  const original = replyToMessageId && state.messages.find((item) => item.id === replyToMessageId && item.groupId === request.params.id)
  if (replyToMessageId && !original) return reply.code(400).send({ success: false, error: { code: 'INVALID_REPLY_REFERENCE', message: 'Reply target must be in this chat' } })
  const message = {
    id: clientMessageId || randomUUID(),
    groupId: request.params.id,
    senderId: request.user.id,
    senderName: request.user.displayName,
    senderUsername: request.user.username,
    senderAvatarUrl: state.profiles.find((item) => item.userId === request.user.id)?.avatarUrl || null,
    text,
    emoji: request.body?.emoji || null,
    createdAt: now(),
    deletedAt: null,
    replyTo: original ? {
      id: original.id,
      senderName: original.senderName,
      text: original.deletedAt ? 'This message was deleted' : original.text,
      emoji: original.deletedAt ? null : original.emoji || null,
      deletedAt: original.deletedAt || null,
    } : null,
  }
  message.replyToMessageId = replyToMessageId
  state.messages.push(message)
  io.to(`group:${request.params.id}`).emit('message.created', message)
  return reply.code(201).send({ success: true, data: message })
})
app.delete('/api/groups/:id/messages/:messageId', { preHandler: requireAuth }, async (request, reply) => {
  const { id: groupId, messageId } = request.params
  if (!demoMode && (!isUuid(groupId) || !isUuid(messageId))) {
    return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Message not found' } })
  }
  let message
  if (demoMode) {
    const group = state.groups.find((item) => item.id === groupId)
    if (!group) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    if (!group.members?.some((member) => member.userId === request.user.id || member.id === request.user.id)) {
      return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
    }
    const existing = state.messages.find((item) => item.id === messageId && item.groupId === groupId)
    if (!existing) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Message not found' } })
    if (existing.senderId !== request.user.id) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'You can only delete your own messages' } })
    if (!existing.deletedAt) {
      existing.text = 'This message was deleted'
      existing.emoji = null
      existing.deletedAt = now()
    }
    message = existing
  } else {
    if (!await getPersistentGroup(groupId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Group not found' } })
    if (!await isPersistentGroupMember(groupId, request.user.id)) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
    try {
      message = await deletePersistentMessage({ messageId, groupId, senderId: request.user.id })
    } catch (error) {
      if (error.message === 'MESSAGE_FORBIDDEN') return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'You can only delete your own messages' } })
      throw error
    }
    if (!message) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Message not found' } })
  }
  io.to(`group:${groupId}`).emit('message.deleted', message)
  return { success: true, data: message }
})
app.get('/api/game/rounds/current', async () => {
  const finalized = demoMode
    ? settleDemoRound(state.rounds.slice().reverse().find((item) => item.status === 'active'))
    : await settleExpiredGameRound(GAME_COLORS)
  const currentRound = demoMode ? getDemoCurrentRound() : await getCurrentGameRound(GAME_COLORS)
  if (!demoMode) await sendPendingAndroidGameResultNotifications({ logger: app.log })
  if (finalized) void publishOwnerDashboardUpdate()
  return { success: true, data: currentRound }
})
app.post('/api/game/rounds/:id/predictions', { preHandler: requireAuth }, async (request, reply) => {
  const amount = Number(request.body?.amount)
  const round = demoMode
    ? state.rounds.find((item) => item.id === request.params.id)
    : isUuid(request.params.id)
      ? await getGameRound(request.params.id)
      : null
  if (!round || round.status !== 'active' || new Date(round.endTime ?? round.end_time) <= new Date()) return reply.code(400).send({ success: false, error: { code: 'ROUND_CLOSED', message: 'Round is closed' } })
  if (!GAME_COLORS.includes(request.body?.color) || !Number.isInteger(amount) || amount <= 0) return reply.code(400).send({ success: false, error: { code: 'INVALID_PREDICTION', message: 'Prediction is invalid' } })
  if (demoMode && state.predictions.some((item) => item.userId === request.user.id && item.roundId === round.id)) return reply.code(409).send({ success: false, error: { code: 'DUPLICATE_PREDICTION', message: 'Prediction already placed' } })
  const roundNumber = round.roundNumber ?? round.round_number
  try {
    if (demoMode) {
      adjustWallet(request.user.id, -amount, 'GAME_ENTRY', `Round ${roundNumber}`, round.id)
    }
    else {
      const prediction = await createPersistentPrediction({
        userId: request.user.id,
        roundId: round.id,
        color: request.body.color,
        amount,
      })
      void publishOwnerDashboardUpdate()
      return reply.code(201).send({ success: true, data: prediction })
    }
  } catch (error) {
    if (error.message === 'DUPLICATE_PREDICTION') return reply.code(409).send({ success: false, error: { code: error.message, message: 'Prediction already placed' } })
    if (error.message === 'ROUND_CLOSED') return reply.code(400).send({ success: false, error: { code: error.message, message: 'Round is closed' } })
    if (error.message === 'INSUFFICIENT_COINS') return reply.code(400).send({ success: false, error: { code: 'INSUFFICIENT_COINS', message: 'Not enough virtual coins' } })
    throw error
  }
  const prediction = { id: randomUUID(), userId: request.user.id, roundId: round.id, selectedColor: request.body.color, virtualCoinAmount: amount, status: 'pending', createdAt: now() }
  state.predictions.push(prediction)
  void publishOwnerDashboardUpdate()
  return reply.code(201).send({ success: true, data: prediction })
})
app.get('/api/games/history', { preHandler: requireAuth }, async (request, reply) => {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  reply.header('Pragma', 'no-cache')
  reply.header('Expires', '0')
  if (!demoMode) {
    await settleExpiredGameRound(GAME_COLORS)
    await sendPendingAndroidGameResultNotifications({ logger: app.log })
  }
  return {
    success: true,
    data: demoMode ? state.predictions.filter((item) => item.userId === request.user.id) : await getGameHistory(request.user.id),
  }
})
app.get('/api/game/predictions/:id/result', { preHandler: requireAuth }, async (request, reply) => {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  reply.header('Pragma', 'no-cache')
  reply.header('Expires', '0')
  if (!isUuid(request.params.id)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Game result not found' } })
  let prediction = demoMode
    ? state.predictions.find((item) => item.id === request.params.id && item.userId === request.user.id)
    : await getPersistentGameResult(request.params.id, request.user.id)
  if (!demoMode && prediction?.status === 'pending') {
    await settleExpiredGameRound(GAME_COLORS)
    await sendPendingAndroidGameResultNotifications({ logger: app.log })
    prediction = await getPersistentGameResult(request.params.id, request.user.id)
  }
  if (!prediction) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Game result not found' } })
  const round = demoMode ? state.rounds.find((item) => item.id === prediction.roundId) : null
  const data = demoMode
    ? {
      ...prediction,
      roundNumber: round?.roundNumber ?? null,
      result: round?.result ?? null,
      roundStatus: round?.status ?? null,
    }
    : prediction
  if (data.status === 'won' && !demoMode) {
    const wallet = await getPersistentDiamondWallet(request.user.id)
    if (!wallet) throw new Error('DIAMOND_WALLET_NOT_FOUND')
    data.diamondBalance = wallet.balance
  }
  return { success: true, data }
})
app.get('/api/leaderboard', async (request, reply) => {
  if (request.query.metric === 'diamonds') {
    reply.header('Cache-Control', 'no-store')
    const period = request.query.period ?? 'all_time'
    if (!['daily', 'weekly', 'monthly', 'all_time'].includes(period)) {
      return reply.code(400).send({
        success: false,
        error: { code: 'INVALID_LEADERBOARD_PERIOD', message: 'Leaderboard period is invalid' },
      })
    }
    if (demoMode) {
      return reply.code(503).send({
        success: false,
        error: { code: 'DATABASE_REQUIRED', message: 'A persistent database is required for Diamond activity rankings.' },
      })
    }
    const rows = await getDiamondActivityLeaderboard(period)
    return {
      success: true,
      data: rows.map((row, index) => {
        const points = Number(row.points)
        if (!Number.isSafeInteger(points) || points < 0) throw new Error('INVALID_DIAMOND_LEADERBOARD_POINTS')
        return {
          user: {
            id: row.id,
            username: row.username,
            displayName: row.display_name || row.username,
            avatarUrl: row.avatar_url,
            level: row.level || 1,
            hasOwnerFrame: hasOwnerFrame(row),
          },
          points,
          rank: index + 1,
          metric: 'diamond_activity_points',
          period,
        }
      }),
    }
  }

  if (request.query.metric === 'coins') {
    if (!demoMode) {
      const rows = await getPersistentLeaderboard('coins')
      return {
        success: true,
        data: rankCoinBalances(rows.map((row) => ({
          user: {
            id: row.id,
            username: row.username,
            displayName: row.display_name || row.username,
            avatarUrl: row.avatar_url,
            level: row.level || 1,
            hasOwnerFrame: hasOwnerFrame(row),
          },
          coins: row.coins,
        }))),
      }
    }
    const rows = state.users.map((user) => {
      const profile = state.profiles.find((item) => item.userId === user.id)
      const wallet = state.wallets.find((item) => item.userId === user.id)
      return {
        user: {
          id: user.id,
          username: user.username,
          displayName: profile?.displayName || user.displayName,
          avatarUrl: profile?.avatarUrl || null,
          level: profile?.level || 1,
          hasOwnerFrame: hasOwnerFrame(user),
        },
        coins: wallet?.balance || 0,
      }
    })
    return { success: true, data: rankCoinBalances(rows) }
  }

  if (!demoMode) {
    const rows = await getPersistentLeaderboard('total_wins')
    return {
      success: true,
      data: rows.map((row, index) => ({
        user: publicUser(mapUser(row)),
        wins: row.wins,
        games: row.games,
        score: row.wins,
        rank: index + 1,
        metric: 'total_wins',
      })),
    }
  }
  const rows = state.users.map((user) => ({ user: publicUser(user), wins: user.wins || 0, games: user.gamesPlayed || 0, score: user.wins || 0 })).sort(compareTotalWins).map((row, index) => ({ ...row, rank: index + 1, metric: 'total_wins' }))
  return { success: true, data: rows }
})
app.get('/api/notifications', { preHandler: requireAuth }, async (request) => ({
  success: true,
  data: demoMode ? state.notifications.filter((item) => item.userId === request.user.id) : await getPersistentNotifications(request.user.id),
}))
app.post('/api/notifications/read-all', { preHandler: requireAuth }, async (request) => {
  if (demoMode) state.notifications.filter((item) => item.userId === request.user.id).forEach((item) => { item.readAt = now() })
  else await markPersistentNotificationsRead(request.user.id)
  return { success: true, data: null }
})
app.get('/api/admin/stats', { preHandler: requireOwnerAdmin }, async () => ({
  success: true,
  data: demoMode
    ? { users: state.users.length, groups: state.groups.length, messages: state.messages.length, rounds: state.rounds.length, transactions: state.transactions.length }
    : await getPersistentAdminStats(),
}))
app.get('/api/admin/game', { preHandler: requireOwnerAdmin }, async () => {
  const dashboard = await getOwnerDashboardSnapshot()
  const history = demoMode
    ? getDemoRoundHistory({ limit: 10, offset: 0 })
    : await getGameRoundHistory({ limit: 10, offset: 0 })
  return { success: true, data: { ...dashboard, history } }
})
app.get('/api/admin/game/rounds', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const { status, from, to } = request.query
  const allowedStatuses = new Set(['scheduled', 'active', 'closed', 'processing', 'completed', 'paused'])
  const limit = Number(request.query.limit ?? 10)
  const offset = Number(request.query.offset ?? 0)
  if ((status && status !== 'all' && !allowedStatuses.has(status))
    || !Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isInteger(offset) || offset < 0
    || (from && !Number.isFinite(Date.parse(from)))
    || (to && !Number.isFinite(Date.parse(to)))) {
    return reply.code(400).send({ success: false, error: { code: 'INVALID_FILTER', message: 'Round history filters are invalid' } })
  }
  const filters = { limit, offset, status: status === 'all' ? null : status, from, to }
  const history = demoMode ? getDemoRoundHistory(filters) : await getGameRoundHistory(filters)
  return { success: true, data: history }
})
app.post('/api/admin/game/rounds/:id/pause', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const roundId = request.params.id
  const reason = String(request.body?.reason || '').trim()
  if (!isUuid(roundId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Round not found' } })
  if (reason.length < 3 || reason.length > 300) return reply.code(400).send({ success: false, error: { code: 'INVALID_REASON', message: 'A pause reason of 3-300 characters is required' } })
  try {
    let round
    if (demoMode) {
      round = state.rounds.find((item) => item.id === roundId)
      if (!round) throw new Error('ROUND_NOT_FOUND')
      if (round.status !== 'active') throw new Error('ROUND_NOT_ACTIVE')
      if (new Date(round.endTime) <= new Date()) throw new Error('ROUND_CLOSED')
      round.status = 'paused'
      round.pausedAt = now()
      state.auditEvents.push({ id: randomUUID(), actorId: request.user.id, action: 'game.round.paused', entityType: 'game_round', entityId: roundId, metadata: { reason }, createdAt: now() })
    } else {
      round = await pausePersistentGameRound(roundId, request.user.id, reason)
    }
    void publishOwnerDashboardUpdate()
    return { success: true, data: round }
  } catch (error) {
    if (error.message === 'ROUND_NOT_FOUND') return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Round not found' } })
    if (error.message === 'ROUND_NOT_ACTIVE') return reply.code(409).send({ success: false, error: { code: 'ROUND_NOT_ACTIVE', message: 'Only an active round can be paused' } })
    if (error.message === 'ROUND_CLOSED') return reply.code(409).send({ success: false, error: { code: 'ROUND_CLOSED', message: 'An expired round cannot be paused' } })
    throw error
  }
})
app.post('/api/admin/game/rounds/:id/resume', { preHandler: requireOwnerAdmin }, async (request, reply) => {
  const roundId = request.params.id
  if (!isUuid(roundId)) return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Round not found' } })
  try {
    let round
    if (demoMode) {
      round = state.rounds.find((item) => item.id === roundId)
      if (!round) throw new Error('ROUND_NOT_FOUND')
      if (round.status !== 'paused') throw new Error('ROUND_NOT_PAUSED')
      const pausedDuration = Date.now() - new Date(round.pausedAt).getTime()
      round.endTime = new Date(new Date(round.endTime).getTime() + pausedDuration).toISOString()
      round.pausedAt = null
      round.status = 'active'
      state.auditEvents.push({ id: randomUUID(), actorId: request.user.id, action: 'game.round.resumed', entityType: 'game_round', entityId: roundId, metadata: {}, createdAt: now() })
    } else {
      round = await resumePersistentGameRound(roundId, request.user.id)
    }
    void publishOwnerDashboardUpdate()
    return { success: true, data: round }
  } catch (error) {
    if (error.message === 'ROUND_NOT_FOUND') return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Round not found' } })
    if (error.message === 'ROUND_NOT_PAUSED') return reply.code(409).send({ success: false, error: { code: 'ROUND_NOT_PAUSED', message: 'Only a paused round can be resumed' } })
    throw error
  }
})

io.use(async (socket, next) => {
  try {
    const claims = jwt.verify(socket.handshake.auth?.token, config.JWT_SECRET)
    const user = demoMode
      ? state.users.find((item) => item.id === claims.sub)
      : await getUserById(claims.sub)
    if (!user || user.status !== 'active') {
      throw new Error('Unauthorized')
    }
    socket.user = { sub: user.id, email: user.email, username: user.username, displayName: user.displayName }
    socket.authExpiresAt = Number(claims.exp) * 1000
    next()
  } catch {
    next(new Error('Unauthorized'))
  }
})
io.on('connection', (socket) => {
  socket.data.userId = socket.user.sub
  socket.data.groupIds = []
  socket.data.directIds = []
  void socket.join(`direct:user:${socket.user.sub}`)
  void (async () => {
    try {
      const groupIds = await getUserGroupIds(socket.user.sub)
      socket.data.groupIds = [...new Set([...socket.data.groupIds, ...groupIds])]
      if (socket.connected) await Promise.all(groupIds.map(publishGroupPresence))
    } catch (error) {
      app.log.error({ err: error, userId: socket.user.sub }, 'Unable to initialize group presence')
    }
  })()

  socket.on('admin.game.join', async (acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    if (!matchesOwnerEmail(socket.user.email, config.OWNER_EMAIL)) {
      respond({ success: false, error: { code: 'FORBIDDEN', message: 'Owner access required' } })
      return
    }
    await socket.join('admin:game')
    respond({ success: true })
  })
  socket.on('direct.join', async (conversationId, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    try {
      const authorized = typeof conversationId === 'string' && isUuid(conversationId) && (demoMode
        ? Boolean(getDemoDirectConversation(conversationId, socket.user.sub))
        : await isDirectConversationParticipant(conversationId, socket.user.sub))
      if (!authorized) {
        respond({ success: false, error: { code: 'FORBIDDEN', message: 'Personal conversation access denied' } })
        return
      }
      await socket.join(`direct:${conversationId}`)
      socket.data.directIds = [...new Set([...(socket.data.directIds || []), conversationId])]
      let delivered = []
      if (demoMode) {
        const deliveredAt = now()
        for (const message of state.directMessages) {
          if (message.conversationId === conversationId
            && normalizeDirectUsername(message.recipientUsername) === normalizeDirectUsername(socket.user.username)
            && !message.deliveredAt && !message.deletedAt) {
            message.deliveredAt = deliveredAt
            message.deliveryStatus = 'delivered'
            delivered.push({ id: message.id, deliveredAt })
          }
        }
      } else {
        delivered = await markDirectMessagesDelivered({ conversationId, userId: socket.user.sub })
      }
      for (const receipt of delivered) {
        io.to(`direct:${conversationId}`).emit('message.delivered', {
          conversationId,
          messageId: receipt.id,
          userId: socket.user.sub,
          deliveredAt: receipt.delivered_at || receipt.deliveredAt,
        })
      }
      respond({ success: true, data: { conversationId } })
    } catch (error) {
      app.log.error({ err: error, conversationId, userId: socket.user.sub }, 'Unable to authorize Socket.IO direct conversation join')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to join personal conversation' } })
    }
  })
  socket.on('direct.leave', (conversationId) => {
    if (typeof conversationId !== 'string' || !socket.rooms.has(`direct:${conversationId}`)) return
    void socket.leave(`direct:${conversationId}`)
    socket.data.directIds = (socket.data.directIds || []).filter((id) => id !== conversationId)
  })
  socket.on('group.join', async (groupId, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    try {
      const authorized = typeof groupId === 'string' && (demoMode
        ? state.users.some((user) => user.id === socket.user.sub && user.status === 'active')
          && state.groups.find((group) => group.id === groupId)?.members?.some((member) => member.userId === socket.user.sub || member.id === socket.user.sub)
        : isUuid(groupId) && await isPersistentGroupMember(groupId, socket.user.sub))
      if (!authorized) {
        respond({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
        return
      }
      await socket.join(`group:${groupId}`)
      socket.data.groupIds = [...new Set([...(socket.data.groupIds || []), groupId])]
      await publishGroupPresence(groupId)
      respond({ success: true })
    } catch (error) {
      app.log.error(error, 'Unable to authorize Socket.IO group join')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to join group' } })
    }
  })
  socket.on('group.leave', (groupId) => {
    if (typeof groupId === 'string') socket.leave(`group:${groupId}`)
  })
  socket.on('typing', ({ groupId, typing } = {}) => {
    if (typeof groupId === 'string' && socket.rooms.has(`group:${groupId}`)) {
      socket.to(`group:${groupId}`).emit('typing', { userId: socket.user.sub, typing })
    }
  })

  socket.on('voice.room.join', async (groupId, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    try {
      if (!requireLiveVoiceSession(socket)) return
      if (typeof groupId !== 'string' || !await canJoinVoiceRoom(groupId, socket.user.sub)) {
        respond({ success: false, error: { code: 'FORBIDDEN', message: 'Group access denied' } })
        return
      }
      await socket.join(voiceRoomName(groupId))
      socket.data.voiceGroups ||= new Set()
      socket.data.voiceGroups.add(groupId)
      respond({
        success: true,
        data: {
          ...(await getVoiceSnapshot(groupId)),
          iceServers: getVoiceIceServers(socket.user.sub),
        },
      })
      await publishVoiceSnapshot(groupId)
    } catch (error) {
      app.log.error(error, 'Unable to join voice room')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to join voice room' } })
    }
  })

  socket.on('voice.seat.join', async ({ groupId, seatNumber } = {}, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    try {
      if (!requireLiveVoiceSession(socket)) return
      if (typeof groupId !== 'string' || !socket.rooms.has(voiceRoomName(groupId))
        || !await canJoinVoiceRoom(groupId, socket.user.sub)) {
        respond({ success: false, error: { code: 'FORBIDDEN', message: 'Join this group voice room first' } })
        return
      }
      const requestedSeat = seatNumber == null ? null : Number(seatNumber)
      const allocatedSeat = await claimSeat(groupId, socket.user.sub, socket.id, requestedSeat)
      respond({ success: true, data: { seatNumber: allocatedSeat } })
      await publishVoiceSnapshot(groupId)
    } catch (error) {
      const messages = {
        INVALID_VOICE_SEAT: 'Choose a seat from 1 to 8.',
        VOICE_SEAT_IN_USE: 'Your account already has a seat open on another device.',
        VOICE_ALREADY_SEATED: 'Leave your current seat before choosing another.',
        VOICE_ROOM_FULL: 'All 8 seats are occupied. You can stay in the audience and request a seat later.',
        VOICE_ROOM_FORBIDDEN: 'Group access denied',
      }
      if (!messages[error.message]) app.log.error(error, 'Unable to allocate voice seat')
      respond({ success: false, error: { code: error.message || 'INTERNAL', message: messages[error.message] || 'Unable to join a seat' } })
    }
  })

  socket.on('voice.seat.leave', async (groupId, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    if (typeof groupId !== 'string' || !socket.rooms.has(voiceRoomName(groupId))) {
      respond({ success: false, error: { code: 'FORBIDDEN', message: 'Join this group voice room first' } })
      return
    }
    try {
      await releaseSeat(groupId, socket.user.sub, socket.id)
      removeSpeakingUser(speakingUsers, groupId, socket.user.sub)
      respond({ success: true })
      await publishVoiceSnapshot(groupId)
    } catch (error) {
      app.log.error(error, 'Unable to release voice seat')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to leave seat' } })
    }
  })

  socket.on('voice.seat.mute', async ({ groupId, muted } = {}, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    if (!requireLiveVoiceSession(socket) || typeof groupId !== 'string' || typeof muted !== 'boolean'
      || !socket.rooms.has(voiceRoomName(groupId))
      || !await ownSeat(groupId, socket.user.sub, socket.id)) {
      respond({ success: false, error: { code: 'FORBIDDEN', message: 'Only your active seat can change microphone state' } })
      return
    }
    try {
      if (!await updateSeatMute(groupId, socket.user.sub, socket.id, muted)) {
        respond({ success: false, error: { code: 'FORBIDDEN', message: 'Your seat is no longer active' } })
        return
      }
      if (muted) removeSpeakingUser(speakingUsers, groupId, socket.user.sub)
      respond({ success: true })
      await publishVoiceSnapshot(groupId)
    } catch (error) {
      app.log.error(error, 'Unable to update microphone state')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to update microphone state' } })
    }
  })

  socket.on('voice.seat.heartbeat', async (groupId) => {
    if (!requireLiveVoiceSession(socket)) return
    if (typeof groupId === 'string' && socket.rooms.has(voiceRoomName(groupId))) {
      await renewSeat(groupId, socket.user.sub, socket.id)
    }
  })

  socket.on('voice.speaking', async ({ groupId, speaking } = {}) => {
    if (!requireLiveVoiceSession(socket) || typeof groupId !== 'string' || typeof speaking !== 'boolean'
      || !socket.rooms.has(voiceRoomName(groupId))
      || !await ownSeat(groupId, socket.user.sub, socket.id)) return
    const seats = await getVoiceSeats(groupId)
    const ownSeatState = seats.find((seat) => seat.userId === socket.user.sub)
    if (!ownSeatState || ownSeatState.muted) return
    if (!speaking) removeSpeakingUser(speakingUsers, groupId, socket.user.sub)
    else {
      if (!speakingUsers.has(groupId)) speakingUsers.set(groupId, new Set())
      speakingUsers.get(groupId).add(socket.user.sub)
    }
    await publishVoiceSnapshot(groupId)
  })

  socket.on('voice.signal', async ({ groupId, toUserId, signal } = {}) => {
    if (!requireLiveVoiceSession(socket) || typeof groupId !== 'string' || typeof toUserId !== 'string'
      || !socket.rooms.has(voiceRoomName(groupId))
      || !signal || !['offer', 'answer', 'candidate', 'restart'].includes(signal.type)) return
    const senderIsSeated = await ownSeat(groupId, socket.user.sub, socket.id)
    if ((!senderIsSeated && signal.type === 'offer') || toUserId === socket.user.sub) return
    let serialized
    try { serialized = JSON.stringify(signal) } catch { return }
    if (serialized.length > 16_000) return
    if (signal.type === 'candidate'
      && (typeof signal.candidate?.candidate !== 'string' || signal.candidate.candidate.length > 2_048)) return
    const seats = await getVoiceSeats(groupId)
    const targetIsSeated = seats.some((seat) => seat.userId === toUserId)
    if (senderIsSeated && !targetIsSeated && !['offer', 'candidate', 'restart'].includes(signal.type)) return
    if (!senderIsSeated && !targetIsSeated) return
    const description = signal.sdp || signal.description?.sdp || ''
    if (!senderIsSeated && signal.type === 'answer') {
      const audioSections = description.split(/(?=^m=)/m).filter((section) => /^m=audio\b/m.test(section))
      if (!audioSections.length || audioSections.some((section) => !/^a=(recvonly|inactive)\s*$/m.test(section))) return
    }
    const targetSocketId = targetIsSeated
      ? await seatSocketId(groupId, toUserId)
      : (await io.in(voiceRoomName(groupId)).fetchSockets()).find((peer) => peer.user?.sub === toUserId)?.id
    const targetSocket = targetSocketId ? io.sockets.sockets.get(targetSocketId) : null
    if (!targetSocket || !targetSocket.rooms.has(voiceRoomName(groupId))) return
    targetSocket.emit('voice.signal', { groupId, fromUserId: socket.user.sub, signal })
  })

  socket.on('voice.room.leave', async (groupId, acknowledge) => {
    const respond = typeof acknowledge === 'function' ? acknowledge : () => {}
    if (typeof groupId !== 'string' || !socket.rooms.has(voiceRoomName(groupId))) {
      respond({ success: true })
      return
    }
    try {
      await releaseSeat(groupId, socket.user.sub, socket.id)
      removeSpeakingUser(speakingUsers, groupId, socket.user.sub)
      await socket.leave(voiceRoomName(groupId))
      socket.data.voiceGroups?.delete(groupId)
      respond({ success: true })
      await publishVoiceSnapshot(groupId)
    } catch (error) {
      app.log.error(error, 'Unable to leave voice room')
      respond({ success: false, error: { code: 'INTERNAL', message: 'Unable to leave voice room' } })
    }
  })

  socket.on('disconnect', async () => {
    for (const groupId of socket.data.voiceGroups || []) {
      const releasedSeat = await releaseSeat(groupId, socket.user.sub, socket.id)
      if (releasedSeat != null) removeSpeakingUser(speakingUsers, groupId, socket.user.sub)
      await publishVoiceSnapshot(groupId)
    }
    await Promise.all((socket.data.groupIds || []).map(publishGroupPresence))
  })
})

const roundSettlementInterval = setInterval(async () => {
  try {
    const completed = demoMode
      ? settleDemoRound(state.rounds.slice().reverse().find((item) => item.status === 'active'))
      : await settleExpiredGameRound(GAME_COLORS)
    if (!demoMode) await sendPendingAndroidGameResultNotifications({ logger: app.log })
    if (completed) await publishOwnerDashboardUpdate()
  } catch (error) {
    app.log.error(error, 'Unable to settle an expired game round')
  }
}, 1000)
roundSettlementInterval.unref()

const port = Number(config.PORT)
await app.listen({ port, host: '0.0.0.0' })
app.log.info(`OtazexPlay backend listening on ${port} (${demoMode ? 'demo memory mode' : 'postgres mode'})`)
