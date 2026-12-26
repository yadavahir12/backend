import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { FirebaseMessagingConfigurationError } from '../src/firebaseMessaging.js'
import { registerFcmRoutes } from '../src/fcmRoutes.js'

const ownerId = '4f83212c-6518-40f2-b6ec-75b8e8a1d180'
const userId = '762cf493-a8c3-47b0-b82c-0acbdbaab7a3'
const otherUserId = '39fbc6de-8dad-42aa-a379-630f67dc9088'

function createHarness() {
  const app = Fastify({ logger: false })
  const records = new Map()
  const sends = []
  const firebaseChecks = []
  const users = new Map([
    ['owner-token', { id: ownerId, email: 'owner@example.com' }],
    ['user-token', { id: userId, email: 'user@example.com' }],
    ['other-user-token', { id: otherUserId, email: 'other@example.com' }],
  ])
  const requireAuth = async (request, reply) => {
    const user = users.get(request.headers.authorization)
    if (!user) {
      return reply.code(401).send({ success: false, error: { code: 'AUTH_REQUIRED' } })
    }
    request.user = user
  }
  const requireOwnerAdmin = async (request, reply) => {
    await requireAuth(request, reply)
    if (reply.sent) return
    if (request.user.email !== 'owner@example.com') {
      return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN' } })
    }
  }
  const tokenStore = {
    async register(registeredUserId, token) {
      const existing = [...records.values()].find((record) => record.token === token)
      if (existing && existing.userId !== registeredUserId) {
        const error = new Error('FCM token is already registered to another user')
        error.code = 'FCM_TOKEN_IN_USE'
        throw error
      }
      if (existing) return { id: existing.id }
      const id = randomUUID()
      records.set(id, { id, userId: registeredUserId, token })
      return { id }
    },
    async remove(registeredUserId, tokenId) {
      const record = records.get(tokenId)
      if (!record || record.userId !== registeredUserId) return null
      records.delete(tokenId)
      return { id: tokenId }
    },
    async getForUser(targetUserId) {
      return [...records.values()]
        .filter((record) => record.userId === targetUserId)
        .map((record) => record.token)
    },
    async getAll() {
      return [...records.values()].map((record) => record.token)
    },
    async getSummaryForUsername(username) {
      assert.equal(username, 'raviyadav')
      return { found: true, active: true, activeAndroidTokenCount: 3 }
    },
  }

  registerFcmRoutes(app, {
    requireAuth,
    requireOwnerAdmin,
    databaseAvailable: () => true,
    tokenStore,
    inspectFirebaseAdmin() {
      firebaseChecks.push(true)
      return { initialized: true }
    },
    sendNotification: async (tokens, notification) => {
      sends.push({ tokens, notification })
      return { deviceCount: tokens.length, sentCount: tokens.length, failedCount: 0, removedTokenCount: 0 }
    },
  })
  return { app, records, sends, firebaseChecks }
}

test('FCM token routes require authentication and restrict token access to the owning user', async () => {
  const { app, records } = createHarness()
  try {
    const unauthenticated = await app.inject({
      method: 'POST',
      url: '/api/users/me/android-device-tokens',
      payload: { token: 'first-device-token', platform: 'android' },
    })
    assert.equal(unauthenticated.statusCode, 401)

    const wrongPlatform = await app.inject({
      method: 'POST',
      url: '/api/users/me/android-device-tokens',
      headers: { authorization: 'user-token' },
      payload: { token: 'website-token', platform: 'web' },
    })
    assert.equal(wrongPlatform.statusCode, 400)

    const first = await app.inject({
      method: 'POST',
      url: '/api/users/me/android-device-tokens',
      headers: { authorization: 'user-token' },
      payload: { token: 'first-device-token', platform: 'android' },
    })
    const second = await app.inject({
      method: 'POST',
      url: '/api/users/me/android-device-tokens',
      headers: { authorization: 'user-token' },
      payload: { token: 'second-device-token', platform: 'android' },
    })
    assert.equal(first.statusCode, 201)
    assert.equal(second.statusCode, 201)
    assert.equal(records.size, 2)
    assert.doesNotMatch(first.body, /first-device-token/)

    const stolen = await app.inject({
      method: 'POST',
      url: '/api/users/me/android-device-tokens',
      headers: { authorization: 'other-user-token' },
      payload: { token: 'first-device-token', platform: 'android' },
    })
    assert.equal(stolen.statusCode, 409)

    const crossUserDelete = await app.inject({
      method: 'DELETE',
      url: `/api/users/me/android-device-tokens/${JSON.parse(first.body).data.id}`,
      headers: { authorization: 'other-user-token' },
    })
    assert.equal(crossUserDelete.statusCode, 404)
    assert.equal(records.size, 2)

    const ownDelete = await app.inject({
      method: 'DELETE',
      url: `/api/users/me/android-device-tokens/${JSON.parse(first.body).data.id}`,
      headers: { authorization: 'user-token' },
    })
    assert.equal(ownDelete.statusCode, 200)
    assert.equal(records.size, 1)
  } finally {
    await app.close()
  }
})

test('only the owner administrator can send user and broadcast Android notifications', async () => {
  const { app, sends } = createHarness()
  try {
    for (const token of ['user-phone-token', 'user-tablet-token']) {
      await app.inject({
        method: 'POST',
        url: '/api/users/me/android-device-tokens',
        headers: { authorization: 'user-token' },
        payload: { token, platform: 'android' },
      })
    }

    const notification = {
      title: 'Round update',
      body: 'A new round is ready.',
      data: { deepLink: 'otazexplay://rounds/current' },
    }
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/admin/notifications/android/users/${userId}`,
      headers: { authorization: 'user-token' },
      payload: notification,
    })
    assert.equal(forbidden.statusCode, 403)
    assert.equal(sends.length, 0)

    const individual = await app.inject({
      method: 'POST',
      url: `/api/admin/notifications/android/users/${userId}`,
      headers: { authorization: 'owner-token' },
      payload: notification,
    })
    assert.equal(individual.statusCode, 200)
    assert.equal(JSON.parse(individual.body).data.deviceCount, 2)
    assert.deepEqual(sends[0].notification.data, notification.data)
    assert.equal(sends[0].tokens.length, 2)

    const broadcast = await app.inject({
      method: 'POST',
      url: '/api/admin/notifications/android/broadcast',
      headers: { authorization: 'owner-token' },
      payload: notification,
    })
    assert.equal(broadcast.statusCode, 200)
    assert.equal(JSON.parse(broadcast.body).data.deviceCount, 2)
    assert.equal(sends.length, 2)
  } finally {
    await app.close()
  }
})

test('FCM diagnostics require owner access and report readiness without sending or exposing secrets', async () => {
  const { app, sends, firebaseChecks } = createHarness()
  try {
    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/api/admin/notifications/android/diagnostics',
    })
    assert.equal(unauthenticated.statusCode, 401)

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/notifications/android/diagnostics',
      headers: { authorization: 'user-token' },
    })
    assert.equal(forbidden.statusCode, 403)
    assert.equal(firebaseChecks.length, 0)

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/notifications/android/diagnostics',
      headers: { authorization: 'owner-token' },
    })
    const body = JSON.parse(response.body)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(body.data.ownerAccess, {
      ownerEmailConfigured: true,
      authenticatedEmailMatchesOwner: true,
    })
    assert.deepEqual(body.data.firebaseAdmin, { initialized: true })
    assert.deepEqual(body.data.targetUser, {
      username: 'raviyadav',
      found: true,
      active: true,
      activeAndroidTokenCount: 3,
      hasExpectedAndroidTokenCount: true,
    })
    assert.equal(body.data.readyForIndividualNotification, true)
    assert.equal(firebaseChecks.length, 1)
    assert.equal(sends.length, 0)
    assert.doesNotMatch(response.body, /owner@example\.com|device-token|private_key|JWT/i)
  } finally {
    await app.close()
  }
})

test('notification routes report missing Firebase credentials without leaking details', async () => {
  const app = Fastify({ logger: false })
  const requireOwnerAdmin = async (request) => {
    request.user = { id: ownerId, email: 'owner@example.com' }
  }
  registerFcmRoutes(app, {
    requireAuth: async () => {},
    requireOwnerAdmin,
    databaseAvailable: () => true,
    tokenStore: {
      async getForUser() { return ['private-device-token'] },
      async getAll() { return ['private-device-token'] },
    },
    async sendNotification() {
      throw new FirebaseMessagingConfigurationError('FCM_NOT_CONFIGURED', 'credentials must remain private')
    },
  })
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/api/admin/notifications/android/users/${userId}`,
      payload: { title: 'Test', body: 'Test body' },
    })
    assert.equal(response.statusCode, 503)
    assert.doesNotMatch(response.body, /private-device-token|credentials must remain private/)
  } finally {
    await app.close()
  }
})
