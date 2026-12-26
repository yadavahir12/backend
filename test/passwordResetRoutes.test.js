import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import bcrypt from 'bcryptjs'
import { registerPasswordResetRoutes } from '../src/passwordResetRoutes.js'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ADMIN_ID = '22222222-2222-4222-8222-222222222222'

function createStore() {
  const requests = new Map()
  const users = new Map([[
    USER_ID,
    {
      id: USER_ID,
      username: 'player',
      phoneNumber: '+919876543210',
      phoneVerified: true,
      password_hash: bcrypt.hashSync('original-password', 4),
      must_change_password: false,
      sessionVersion: 0,
    },
  ]])
  const limits = new Map()

  function getRequest(id) {
    const request = requests.get(id)
    if (!request) return null
    const user = request.userId ? users.get(request.userId) : null
    return {
      ...request,
      accountFound: Boolean(user),
      phoneMatches: Boolean(user && user.phoneVerified && user.phoneNumber === request.phoneNumber),
    }
  }

  return {
    requests,
    users,
    consumePasswordResetRateLimit: async (key) => {
      const count = (limits.get(key) || 0) + 1
      limits.set(key, count)
      return { allowed: count <= 5, retryAfterSeconds: 900 }
    },
    createPasswordResetRequest: async ({ username, phoneNumber, email }) => {
      const duplicate = [...requests.values()].some((item) =>
        item.status === 'pending' && item.username.toLowerCase() === username.toLowerCase() && item.phoneNumber === phoneNumber)
      const user = [...users.values()].find((item) =>
        item.username.toLowerCase() === username.toLowerCase()
        && item.phoneVerified
        && item.phoneNumber === phoneNumber)
      if (duplicate) {
        const existing = [...requests.values()].find((item) =>
          item.status === 'pending' && item.username.toLowerCase() === username.toLowerCase() && item.phoneNumber === phoneNumber)
        if (!existing.userId && user) existing.userId = user.id
        return { duplicate: true }
      }
      const id = randomUUID()
      requests.set(id, {
        id,
        userId: user?.id ?? null,
        username,
        phoneNumber,
        email,
        status: 'pending',
        requestDate: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        temporaryPasswordGeneratedAt: null,
      })
      return { duplicate: false }
    },
    listPasswordResetRequests: async ({ status, limit, offset }) => {
      const items = [...requests.values()]
        .filter((item) => !status || item.status === status)
        .slice(offset, offset + limit)
        .map((item) => getRequest(item.id))
      return { items, total: items.length }
    },
    getPasswordResetRequest: async (id) => getRequest(id),
    updatePasswordResetRequestStatus: async (id, status, adminId) => {
      const request = requests.get(id)
      if (!request) return null
      const allowed = (request.status === 'pending' && ['approved', 'rejected'].includes(status))
        || (request.status === 'approved' && status === 'completed')
      if (!allowed) {
        const error = new Error('INVALID_STATUS_TRANSITION')
        error.code = 'INVALID_STATUS_TRANSITION'
        throw error
      }
      const user = request.userId ? users.get(request.userId) : null
      if (status === 'approved'
        && (!user || !user.phoneVerified || user.phoneNumber !== request.phoneNumber)) {
        const error = new Error('PHONE_NOT_VERIFIED')
        error.code = error.message
        throw error
      }
      request.status = status
      request.processedBy = adminId
      request.updatedAt = new Date().toISOString()
      return getRequest(id)
    },
    setTemporaryPassword: async (id, passwordHash) => {
      const request = requests.get(id)
      if (!request) {
        const error = new Error('PASSWORD_RESET_NOT_FOUND')
        error.code = error.message
        throw error
      }
      if (request.status !== 'approved') {
        const error = new Error('PASSWORD_RESET_NOT_APPROVED')
        error.code = error.message
        throw error
      }
      if (request.temporaryPasswordGeneratedAt) {
        const error = new Error('TEMPORARY_PASSWORD_ALREADY_GENERATED')
        error.code = error.message
        throw error
      }
      const user = request.userId ? users.get(request.userId) : null
      if (!user) {
        const error = new Error('PASSWORD_RESET_USER_NOT_FOUND')
        error.code = error.message
        throw error
      }
      if (!user.phoneVerified || user.phoneNumber !== request.phoneNumber) {
        const error = new Error('PHONE_NOT_VERIFIED')
        error.code = error.message
        throw error
      }
      user.password_hash = passwordHash
      user.must_change_password = true
      user.sessionVersion += 1
      request.temporaryPasswordGeneratedAt = new Date().toISOString()
      return { userId: user.id, sessionVersion: user.sessionVersion }
    },
    getUserCredentialsById: async (id) => {
      const user = users.get(id)
      return user ? { password_hash: user.password_hash, must_change_password: user.must_change_password } : null
    },
    changeTemporaryPassword: async (id, oldHash, newHash) => {
      const user = users.get(id)
      if (!user || user.password_hash !== oldHash || !user.must_change_password) {
        const error = new Error('PASSWORD_CHANGE_NOT_REQUIRED')
        error.code = error.message
        throw error
      }
      user.password_hash = newHash
      user.must_change_password = false
      user.sessionVersion += 1
      for (const request of requests.values()) {
        if (request.userId === id && request.status === 'approved') request.status = 'completed'
      }
    },
  }
}

function createApp() {
  const app = Fastify()
  const store = createStore()
  const requireOwnerAdmin = async (request, reply) => {
    const token = request.headers.authorization
    if (token === 'Bearer owner-admin') {
      request.user = { id: ADMIN_ID }
      return
    }
    const isUser = token === 'Bearer regular-user'
    return reply.code(isUser ? 403 : 401).send({
      success: false,
      error: { code: isUser ? 'FORBIDDEN' : 'AUTH_REQUIRED', message: 'Admin access required' },
    })
  }
  const requirePasswordChangeAuth = async (request, reply) => {
    if (request.headers.authorization !== 'Bearer temporary-user') {
      return reply.code(401).send({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication required' } })
    }
    request.user = { id: USER_ID, mustChangePassword: true }
  }
  registerPasswordResetRoutes(app, {
    database: {},
    jwtSecret: 'a-test-secret-that-is-at-least-16-characters',
    requireOwnerAdmin,
    requirePasswordChangeAuth,
    store,
  })
  return { app, store }
}

async function createRequest(app, body) {
  return app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: body })
}

test('public reset requests validate inputs, normalize details, and do not disclose account matches', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())

  const matched = await createRequest(app, {
    username: 'player',
    phoneNumber: ' +91 (98765) 43210 ',
  })
  const unmatched = await createRequest(app, {
    username: 'unknown-user',
    phoneNumber: '+14155550123',
    email: 'person@example.com',
  })

  assert.equal(matched.statusCode, 202)
  assert.deepEqual(matched.json(), unmatched.json())
  assert.equal(store.requests.size, 2)
  assert.equal([...store.requests.values()][0].phoneNumber, '+919876543210')
  assert.equal([...store.requests.values()][0].email, null)
  assert.equal(unmatched.json().data.message.includes('administrator'), true)

  const invalid = await createRequest(app, { username: '', phoneNumber: 'not-a-number' })
  assert.equal(invalid.statusCode, 400)
  assert.equal(store.requests.size, 2)
  const invalidEmail = await createRequest(app, { username: 'player', phoneNumber: '+919876543210', email: 42 })
  assert.equal(invalidEmail.statusCode, 400)
})

test('duplicate pending requests are suppressed and public requests are rate limited', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  const body = { username: 'player', phoneNumber: '+919876543210' }

  const first = await createRequest(app, body)
  const duplicate = await createRequest(app, body)
  assert.equal(first.statusCode, 202)
  assert.deepEqual(first.json(), duplicate.json())
  assert.equal(store.requests.size, 1)

  for (let index = 2; index < 5; index += 1) {
    await createRequest(app, { username: `player-${index}`, phoneNumber: `+1415555012${index}` })
  }
  const limited = await createRequest(app, { username: 'another-player', phoneNumber: '+14155550129' })
  assert.equal(limited.statusCode, 429)
  assert.equal(limited.headers['retry-after'], '900')
})

test('only a currently verified matching phone can qualify a reset request', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  const headers = { authorization: 'Bearer owner-admin' }

  await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const requestId = [...store.requests.keys()][0]
  store.users.get(USER_ID).phoneVerified = false
  const approval = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${requestId}/status`,
    headers,
    payload: { status: 'approved' },
  })
  assert.equal(approval.statusCode, 409)
  assert.equal(approval.json().error.code, 'PHONE_NOT_VERIFIED')

  const unmatched = await createRequest(app, { username: 'player', phoneNumber: '+14155550123' })
  assert.equal(unmatched.statusCode, 202)
  const unmatchedRequest = [...store.requests.values()].find((item) => item.phoneNumber === '+14155550123')
  assert.equal(unmatchedRequest.userId, null)
})

test('a duplicate pending request can link after an admin verifies the submitted phone', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  store.users.get(USER_ID).phoneVerified = false
  const body = { username: 'player', phoneNumber: '+919876543210' }

  assert.equal((await createRequest(app, body)).statusCode, 202)
  const resetRequest = [...store.requests.values()][0]
  assert.equal(resetRequest.userId, null)

  store.users.get(USER_ID).phoneVerified = true
  assert.equal((await createRequest(app, body)).statusCode, 202)
  assert.equal(store.requests.size, 1)
  assert.equal(resetRequest.userId, USER_ID)

  const approval = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${resetRequest.id}/status`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { status: 'approved' },
  })
  assert.equal(approval.statusCode, 200)
})

test('temporary-password issuance rechecks verification after request approval', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const request = [...store.requests.values()][0]
  const headers = { authorization: 'Bearer owner-admin' }

  await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${request.id}/status`,
    headers,
    payload: { status: 'approved' },
  })
  store.users.get(USER_ID).phoneVerified = false
  const issued = await app.inject({
    method: 'POST',
    url: `/api/admin/password-requests/${request.id}/temporary-password`,
    headers,
    payload: {},
  })

  assert.equal(issued.statusCode, 409)
  assert.equal(issued.json().error.code, 'PHONE_NOT_VERIFIED')
  assert.equal(request.temporaryPasswordGeneratedAt, null)
  assert.equal(await bcrypt.compare('original-password', store.users.get(USER_ID).password_hash), true)
})

test('only owner admins can list, inspect, and transition reset requests', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  const created = await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const id = [...store.requests.keys()][0]

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/password-requests' })).statusCode, 401)
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/password-requests', headers: { authorization: 'Bearer regular-user' } })).statusCode, 403)

  const pending = await app.inject({
    method: 'GET',
    url: '/api/admin/password-requests/pending',
    headers: { authorization: 'Bearer owner-admin' },
  })
  assert.equal(pending.statusCode, 200)
  assert.equal(pending.json().data.items[0].phoneMatches, true)
  assert.equal(pending.json().data.total, 1)

  const detail = await app.inject({
    method: 'GET',
    url: `/api/admin/password-requests/${id}`,
    headers: { authorization: 'Bearer owner-admin' },
  })
  assert.equal(detail.statusCode, 200)
  assert.equal(detail.json().data.id, id)
  const all = await app.inject({
    method: 'GET',
    url: '/api/admin/password-requests?limit=10&offset=0',
    headers: { authorization: 'Bearer owner-admin' },
  })
  assert.equal(all.statusCode, 200)
  assert.equal(all.json().data.total, 1)

  const invalidStatus = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { status: 'unknown' },
  })
  assert.equal(invalidStatus.statusCode, 400)

  const approved = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { status: 'approved' },
  })
  assert.equal(approved.statusCode, 200)
  assert.equal(approved.json().data.status, 'approved')

  const rejectedTransition = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { status: 'rejected' },
  })
  assert.equal(rejectedTransition.statusCode, 409)
  assert.equal(created.statusCode, 202)

  await createRequest(app, { username: 'unregistered', phoneNumber: '+14155550123' })
  const rejected = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${[...store.requests.keys()][1]}/status`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { status: 'rejected' },
  })
  assert.equal(rejected.statusCode, 200)
  assert.equal(rejected.json().data.status, 'rejected')
})

test('temporary passwords are hashed, returned once, and must be changed before other access', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const id = [...store.requests.keys()][0]
  const adminHeaders = { authorization: 'Bearer owner-admin' }

  const beforeApproval = await app.inject({
    method: 'POST',
    url: `/api/admin/password-requests/${id}/temporary-password`,
    headers: adminHeaders,
    payload: {},
  })
  assert.equal(beforeApproval.statusCode, 409)

  await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers: adminHeaders,
    payload: { status: 'approved' },
  })
  const issued = await app.inject({
    method: 'POST',
    url: `/api/admin/password-requests/${id}/temporary-password`,
    headers: adminHeaders,
    payload: {},
  })
  const temporaryPassword = issued.json().data.temporaryPassword
  assert.equal(issued.statusCode, 200)
  assert.equal(typeof temporaryPassword, 'string')
  assert.equal(temporaryPassword.length >= 20, true)
  assert.equal(await bcrypt.compare(temporaryPassword, store.users.get(USER_ID).password_hash), true)
  assert.equal(store.users.get(USER_ID).password_hash.includes(temporaryPassword), false)
  assert.equal(store.users.get(USER_ID).must_change_password, true)

  const issuedAgain = await app.inject({
    method: 'POST',
    url: `/api/admin/password-requests/${id}/temporary-password`,
    headers: adminHeaders,
    payload: {},
  })
  assert.equal(issuedAgain.statusCode, 409)
  assert.equal(Object.hasOwn(issuedAgain.json().data || {}, 'temporaryPassword'), false)

  const changed = await app.inject({
    method: 'POST',
    url: '/api/auth/change-temporary-password',
    headers: { authorization: 'Bearer temporary-user' },
    payload: { currentPassword: temporaryPassword, newPassword: 'my-new-password' },
  })
  assert.equal(changed.statusCode, 200)
  assert.equal(changed.json().data.reauthenticationRequired, true)
  assert.equal(store.users.get(USER_ID).must_change_password, false)
  assert.equal(await bcrypt.compare('my-new-password', store.users.get(USER_ID).password_hash), true)
  assert.equal([...store.requests.values()][0].status, 'completed')
})

test('an admin may set a manual temporary password exactly once', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const id = [...store.requests.keys()][0]
  const headers = { authorization: 'Bearer owner-admin' }
  await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers,
    payload: { status: 'approved' },
  })

  const response = await app.inject({
    method: 'POST',
    url: `/api/admin/password-requests/${id}/temporary-password`,
    headers,
    payload: { password: 'manually-set-secret' },
  })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().data.temporaryPassword, 'manually-set-secret')
  assert.equal(await bcrypt.compare('manually-set-secret', store.users.get(USER_ID).password_hash), true)
  assert.equal(Object.values(store.users.get(USER_ID)).includes('manually-set-secret'), false)
})

test('an approved request can be marked completed by its owner admin', async (t) => {
  const { app, store } = createApp()
  t.after(() => app.close())
  await createRequest(app, { username: 'player', phoneNumber: '+919876543210' })
  const id = [...store.requests.keys()][0]
  const headers = { authorization: 'Bearer owner-admin' }
  await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers,
    payload: { status: 'approved' },
  })
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/admin/password-requests/${id}/status`,
    headers,
    payload: { status: 'completed' },
  })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().data.status, 'completed')
})
