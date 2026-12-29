import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import jwt from 'jsonwebtoken'
import { matchesOwnerEmail } from '../src/ownerAccess.js'

const serverPath = fileURLToPath(new URL('../src/server.js', import.meta.url))
const backendDirectory = fileURLToPath(new URL('../', import.meta.url))

async function reservePort() {
  const listener = createServer()
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const { port } = listener.address()
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()))
  return port
}

async function startBackend(ownerEmail, { databaseUrl = '', useDemoMode = true } = {}) {
  const port = await reservePort()
  const child = spawn(process.execPath, [serverPath], {
    cwd: backendDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      DEMO_MODE: useDemoMode ? 'true' : 'false',
      JWT_SECRET: 'owner-access-test-secret-123456',
      OWNER_EMAIL: ownerEmail,
    },
    stdio: 'ignore',
  })
  const baseUrl = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Backend exited before becoming ready (${child.exitCode}).`)
    try {
      const response = await fetch(`${baseUrl}/health`)
      if (response.ok) return { child, baseUrl }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  child.kill()
  throw new Error('Backend did not become ready in time.')
}

async function stopBackend(child) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
}

async function apiRequest(baseUrl, path, { token, cookie, origin, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(origin ? { Origin: origin } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, body: await response.json(), headers: response.headers }
}

test('owner email matching is case-insensitive and denies missing configuration', () => {
  assert.equal(matchesOwnerEmail(' Owner@Example.com ', 'owner@example.COM'), true)
  assert.equal(matchesOwnerEmail('owner@example.com', ''), false)
  assert.equal(matchesOwnerEmail('owner@example.com', undefined), false)
  assert.equal(matchesOwnerEmail('', 'owner@example.com'), false)
})

test('mobile registration validates and deduplicates normalized numbers while supporting mobile login', async () => {
  const backend = await startBackend('')
  try {
    const invalid = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'mobile-player', mobileNumber: '123abc456789', password: 'valid-test-password' },
    })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.error.code, 'INVALID_MOBILE_NUMBER')

    const registration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'mobile-player', mobileNumber: '+91 (98765) 43210', password: 'valid-test-password' },
    })
    assert.equal(registration.status, 201)
    assert.equal(registration.body.data.user.email, null)

    const duplicate = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'another-player', mobileNumber: '0091-98765-43210', password: 'valid-test-password' },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.error.code, 'DUPLICATE_MOBILE_NUMBER')

    const mobileLogin = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: '0091-98765-43210', password: 'valid-test-password' },
    })
    assert.equal(mobileLogin.status, 200)
    assert.equal(mobileLogin.body.data.user.id, registration.body.data.user.id)

    const legacyLogin = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    assert.equal(legacyLogin.status, 200)
    assert.equal(legacyLogin.body.data.user.id, 'demo-user-alex')
  } finally {
    await stopBackend(backend.child)
  }
})

test('group list returns the latest real message preview after sending', async () => {
  const backend = await startBackend('alex@example.com')
  try {
    const login = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    const token = login.body.data.token
    const groups = await apiRequest(backend.baseUrl, '/api/groups', { token })
    const group = groups.body.data.find((item) => item.name === 'Color Chasers')
    assert.ok(group)
    assert.equal((await apiRequest(backend.baseUrl, `/api/groups/${group.id}/join`, {
      token,
      method: 'POST',
      body: {},
    })).status, 200)

    const messageResponse = await apiRequest(backend.baseUrl, `/api/groups/${group.id}/messages`, {
      token,
      method: 'POST',
      body: {
        clientMessageId: '11111111-1111-4111-8111-111111111111',
        text: 'Ready for the next round?',
      },
    })
    assert.equal(messageResponse.status, 201)

    const refreshedGroups = await apiRequest(backend.baseUrl, '/api/groups', { token })
    const refreshedGroup = refreshedGroups.body.data.find((item) => item.id === group.id)
    assert.deepEqual(refreshedGroup.latestMessage, {
      text: 'Ready for the next round?',
      senderName: 'Alex Morgan',
      createdAt: messageResponse.body.data.createdAt,
    })
  } finally {
    await stopBackend(backend.child)
  }
})

test('groups requires valid auth, prefers the Bearer token, and identifies expired tokens', async () => {
  const backend = await startBackend('alex@example.com')
  try {
    const unauthenticated = await apiRequest(backend.baseUrl, '/api/groups')
    assert.equal(unauthenticated.status, 401)
    assert.equal(unauthenticated.body.error.code, 'AUTH_REQUIRED')

    const login = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    assert.equal(login.status, 200)
    const token = login.body.data.token
    const groups = await apiRequest(backend.baseUrl, '/api/groups', {
      token,
      cookie: 'session=stale-cookie-token',
    })
    assert.equal(groups.status, 200)
    assert.ok(Array.isArray(groups.body.data))

    const expiredToken = jwt.sign(
      { sub: 'demo-user-alex' },
      'owner-access-test-secret-123456',
      { expiresIn: -1 },
    )
    const expired = await apiRequest(backend.baseUrl, '/api/groups', { token: expiredToken })
    assert.equal(expired.status, 401)
    assert.equal(expired.body.error.code, 'TOKEN_EXPIRED')

    const invalid = await apiRequest(backend.baseUrl, '/api/groups', { token: 'not-a-jwt' })
    assert.equal(invalid.status, 401)
    assert.equal(invalid.body.error.code, 'INVALID_TOKEN')
  } finally {
    await stopBackend(backend.child)
  }
})

test('login normalizes username/email, preserves credential checks, and CORS covers auth errors', async () => {
  const backend = await startBackend('alex@example.com')
  const origin = 'https://win-chat-frontend.vercel.app'
  try {
    const health = await apiRequest(backend.baseUrl, '/health', { origin })
    assert.equal(health.status, 200)
    assert.equal(health.body.data.status, 'ok')
    const ready = await apiRequest(backend.baseUrl, '/ready', { origin })
    assert.equal(ready.status, 200)
    assert.equal(ready.body.data.status, 'ready')
    assert.equal(ready.headers.get('access-control-allow-origin'), origin)
    assert.match(ready.headers.get('access-control-expose-headers'), /retry-after/i)

    const preflight = await fetch(`${backend.baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,authorization',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
    assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/i)
    assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/i)

    const socketPreflight = await fetch(`${backend.baseUrl}/socket.io/?EIO=4&transport=polling`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'content-type',
      },
    })
    assert.equal(socketPreflight.status, 204)
    assert.equal(socketPreflight.headers.get('access-control-allow-origin'), origin)

    const invalidRegistration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      origin,
      method: 'POST',
      body: { username: '', email: '', password: '' },
    })
    assert.equal(invalidRegistration.status, 400)
    assert.equal(invalidRegistration.headers.get('access-control-allow-origin'), origin)

    const registrationWithoutPhone = await apiRequest(backend.baseUrl, '/api/auth/register', {
      origin,
      method: 'POST',
      body: { username: 'missing-phone', email: 'missing@example.com', password: 'valid-test-password' },
    })
    assert.equal(registrationWithoutPhone.status, 201)

    const invalid = await apiRequest(backend.baseUrl, '/api/auth/login', {
      origin,
      method: 'POST',
      body: { username: 'unknown@example.com', password: 'wrong-password' },
    })
    assert.equal(invalid.status, 401)
    assert.equal(invalid.body.error.code, 'INVALID_CREDENTIALS')
    assert.equal(invalid.headers.get('access-control-allow-origin'), origin)

    for (const path of ['/api/users/me', '/api/groups', '/api/groups/demo-color-chasers/messages']) {
      const protectedResponse = await apiRequest(backend.baseUrl, path, { origin })
      assert.equal(protectedResponse.status, 401, `${path} should require authentication`)
      assert.equal(protectedResponse.headers.get('access-control-allow-origin'), origin)
    }

    const valid = await apiRequest(backend.baseUrl, '/api/auth/login', {
      origin,
      method: 'POST',
      body: { username: '  ALEX@EXAMPLE.COM  ', password: 'demo-password' },
    })
    assert.equal(valid.status, 200)
    assert.equal(valid.body.data.user.id, 'demo-user-alex')

    const registration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      origin,
      method: 'POST',
      body: { username: '  new-login-test  ', email: ' NewLoginTest@Example.com ', password: 'valid-test-password' },
    })
    assert.equal(registration.status, 201)
    assert.equal(registration.headers.get('access-control-allow-origin'), origin)
    const ownProfile = await apiRequest(backend.baseUrl, '/api/users/me/profile', {
      origin,
      token: registration.body.data.token,
    })

    const forbidden = await apiRequest(backend.baseUrl, '/api/admin/stats', {
      origin,
      token: registration.body.data.token,
    })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.headers.get('access-control-allow-origin'), origin)

    const notFound = await apiRequest(backend.baseUrl, '/api/does-not-exist', { origin })
    assert.equal(notFound.status, 404)
    assert.equal(notFound.headers.get('access-control-allow-origin'), origin)

    const registeredLogin = await apiRequest(backend.baseUrl, '/api/auth/login', {
      origin,
      method: 'POST',
      body: { username: '  NEWLOGINTEST@EXAMPLE.COM ', password: 'valid-test-password' },
    })
    assert.equal(registeredLogin.status, 200)
    assert.equal(registeredLogin.body.data.user.email, 'newlogintest@example.com')
  } finally {
    await stopBackend(backend.child)
  }
})

test('database errors on login still include allowed-origin CORS headers', async () => {
  const backend = await startBackend('alex@example.com', {
    databaseUrl: 'postgres://test:test@127.0.0.1:1/otazexplay?connect_timeout=1',
    useDemoMode: false,
  })
  try {
    const readiness = await apiRequest(backend.baseUrl, '/ready', {
      origin: 'https://win-chat-frontend.vercel.app',
    })
    assert.equal(readiness.status, 503)
    assert.equal(readiness.body.error.code, 'DATABASE_UNAVAILABLE')
    assert.equal(readiness.headers.get('access-control-allow-origin'), 'https://win-chat-frontend.vercel.app')

    const response = await apiRequest(backend.baseUrl, '/api/auth/login', {
      origin: 'https://win-chat-frontend.vercel.app',
      method: 'POST',
      body: { username: 'test-user', password: 'test-password' },
    })
    assert.equal(response.status, 500)
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://win-chat-frontend.vercel.app')
  } finally {
    await stopBackend(backend.child)
  }
})

test('owner status and admin APIs use the authenticated account email', async () => {
  const backend = await startBackend('Alex@Example.com')
  try {
    const ownerLogin = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    assert.equal(ownerLogin.status, 200)
    const ownerToken = ownerLogin.body.data.token
    const regularRegistration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'regular-test', email: 'regular@example.com', password: 'regular-test-password' },
    })
    assert.equal(regularRegistration.status, 201)
    const regularToken = regularRegistration.body.data.token
    const regularUserId = regularRegistration.body.data.user.id

    const [ownerStatus, regularStatus] = await Promise.all([
      apiRequest(backend.baseUrl, '/api/users/me', { token: ownerToken }),
      apiRequest(backend.baseUrl, '/api/users/me?email=alex@example.com', { token: regularToken }),
    ])
    assert.equal(ownerStatus.body.data.isOwnerAdmin, true)
    assert.equal(regularStatus.body.data.isOwnerAdmin, false)
    assert.equal('ownerEmail' in ownerStatus.body.data, false)

    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/stats')).status, 401)
    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/stats', { token: regularToken })).status, 403)
    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/wallet-adjustments', {
      token: regularToken,
      method: 'POST',
      body: {},
    })).status, 403)
    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/stats', { token: ownerToken })).status, 200)

    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/game', { token: regularToken })).status, 403)
    const forbiddenPausePath = '/api/admin/game/rounds/00000000-0000-4000-8000-000000000001/pause'
    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/game/rounds?status=all', { token: regularToken })).status, 403)
    assert.equal((await apiRequest(backend.baseUrl, forbiddenPausePath, {
      token: regularToken,
      method: 'POST',
      body: { reason: 'Should be denied' },
    })).status, 403)
    assert.equal((await apiRequest(backend.baseUrl, forbiddenPausePath.replace('/pause', '/resume'), {
      token: regularToken,
      method: 'POST',
      body: {},
    })).status, 403)
    const adjusted = await apiRequest(backend.baseUrl, '/api/admin/wallet-adjustments', {
      token: ownerToken,
      method: 'POST',
      body: { userId: regularUserId, amount: 100, reason: 'dashboard test', idempotencyKey: 'legacy-adjustment-1' },
    })
    assert.equal(adjusted.status, 200)
    const initialDashboard = await apiRequest(backend.baseUrl, '/api/admin/game', { token: ownerToken })
    assert.equal(initialDashboard.status, 200)
    const roundId = initialDashboard.body.data.currentRound.id
    const ownerPrediction = await apiRequest(backend.baseUrl, `/api/game/rounds/${roundId}/predictions`, {
      token: ownerToken,
      method: 'POST',
      body: { color: 'Red', amount: 50 },
    })
    const regularPrediction = await apiRequest(backend.baseUrl, `/api/game/rounds/${roundId}/predictions`, {
      token: regularToken,
      method: 'POST',
      body: { color: 'Green', amount: 50 },
    })
    assert.equal(ownerPrediction.status, 201)
    assert.equal(regularPrediction.status, 201)
    const populatedDashboard = await apiRequest(backend.baseUrl, '/api/admin/game', { token: ownerToken })
    const statistics = populatedDashboard.body.data.statistics
    assert.equal(statistics.activePlayers, 2)
    assert.equal(statistics.totalSelections, 2)
    assert.deepEqual(statistics.colors.Red, { players: 1, selections: 1, percentage: 50 })
    assert.deepEqual(statistics.colors.Green, { players: 1, selections: 1, percentage: 50 })
    assert.deepEqual(statistics.colors.Violet, { players: 0, selections: 0, percentage: 0 })

    const pause = await apiRequest(backend.baseUrl, `/api/admin/game/rounds/${roundId}/pause`, {
      token: ownerToken,
      method: 'POST',
      body: { reason: 'Testing technical pause' },
    })
    assert.equal(pause.status, 200)
    assert.equal(pause.body.data.status, 'paused')
    const resume = await apiRequest(backend.baseUrl, `/api/admin/game/rounds/${roundId}/resume`, {
      token: ownerToken,
      method: 'POST',
      body: {},
    })
    assert.equal(resume.status, 200)
    assert.equal(resume.body.data.status, 'active')
    const page = await apiRequest(backend.baseUrl, '/api/admin/game/rounds?status=all&limit=10&offset=0', { token: ownerToken })
    assert.equal(page.status, 200)
    assert.equal(page.body.data.total, 1)
  } finally {
    await stopBackend(backend.child)
  }
})

test('owner coin APIs search users and atomically credit, debit, and list transactions', async () => {
  const backend = await startBackend('alex@example.com')
  try {
    const ownerLogin = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    const ownerToken = ownerLogin.body.data.token
    const registration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'coins-target', email: 'coins-target@example.com', password: 'coins-target-password', displayName: 'Coins Target' },
    })
    const targetToken = registration.body.data.token
    const targetId = registration.body.data.user.id

    const userOnlyRequests = [
      ['/api/admin/coins/dashboard', {}],
      ['/api/admin/coins/users', {}],
      [`/api/admin/coins/users/${targetId}`, {}],
      ['/api/admin/coins/transactions', {}],
      ['/api/admin/coins/credit', { method: 'POST', body: { userId: targetId, amount: 1 } }],
      ['/api/admin/coins/debit', { method: 'POST', body: { userId: targetId, amount: 1 } }],
    ]
    for (const [path, options] of userOnlyRequests) {
      assert.equal((await apiRequest(backend.baseUrl, path, { ...options, token: targetToken })).status, 403, path)
    }

    const initialDashboard = await apiRequest(backend.baseUrl, '/api/admin/coins/dashboard', { token: ownerToken })
    assert.equal(initialDashboard.status, 200)
    assert.equal(initialDashboard.body.data.registeredUsers, 2)
    assert.equal(initialDashboard.body.data.totalCoinsHeld, 1250)
    assert.equal(initialDashboard.body.data.totalAdminCredited, 0)

    const userSearch = await apiRequest(backend.baseUrl, '/api/admin/coins/users?search=coins-target&limit=10&offset=0', { token: ownerToken })
    assert.equal(userSearch.status, 200)
    assert.equal(userSearch.body.data.total, 1)
    assert.deepEqual(userSearch.body.data.items[0], {
      id: targetId,
      username: 'coins-target',
      fullName: 'Coins Target',
      balance: 0,
      status: 'active',
    })
    assert.equal('email' in userSearch.body.data.items[0], false)
    const userByUsername = await apiRequest(backend.baseUrl, '/api/admin/coins/users/coins-target', { token: ownerToken })
    assert.equal(userByUsername.body.data.id, targetId)

    const creditBody = {
      userId: targetId,
      amount: 50,
      reason: 'Event participation reward',
      idempotencyKey: 'coins-credit-request-1',
    }
    const credit = await apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
      token: ownerToken,
      method: 'POST',
      body: creditBody,
    })
    assert.equal(credit.status, 201)
    assert.equal(credit.body.data.wallet.balance, 50)
    assert.equal(credit.body.data.transaction.balanceBefore, 0)
    assert.equal(credit.body.data.transaction.balanceAfter, 50)
    assert.equal(credit.body.data.transaction.idempotencyKey, creditBody.idempotencyKey)
    const creditRetry = await apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
      token: ownerToken,
      method: 'POST',
      body: creditBody,
    })
    assert.equal(creditRetry.status, 200)
    assert.equal(creditRetry.body.data.duplicate, true)
    assert.equal(creditRetry.body.data.wallet.balance, 50)

    const debitBody = {
      userId: targetId,
      amount: 25,
      reason: 'Duplicate event credit correction',
      idempotencyKey: 'coins-debit-request-1',
    }
    const debit = await apiRequest(backend.baseUrl, '/api/admin/coins/debit', {
      token: ownerToken,
      method: 'POST',
      body: debitBody,
    })
    assert.equal(debit.status, 201)
    assert.equal(debit.body.data.wallet.balance, 25)
    const debitRetry = await apiRequest(backend.baseUrl, '/api/admin/coins/debit', {
      token: ownerToken,
      method: 'POST',
      body: debitBody,
    })
    assert.equal(debitRetry.status, 200)
    assert.equal(debitRetry.body.data.wallet.balance, 25)

    const concurrentCreditBody = {
      userId: targetId,
      amount: 10,
      reason: 'Concurrent retry protection',
      idempotencyKey: 'coins-concurrent-credit-1',
    }
    const concurrentCredits = await Promise.all([
      apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
        token: ownerToken,
        method: 'POST',
        body: concurrentCreditBody,
      }),
      apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
        token: ownerToken,
        method: 'POST',
        body: concurrentCreditBody,
      }),
    ])
    assert.deepEqual(concurrentCredits.map((result) => result.status).sort(), [200, 201])
    assert.equal(concurrentCredits[0].body.data.wallet.balance, 35)
    assert.equal(concurrentCredits[1].body.data.wallet.balance, 35)

    const insufficient = await apiRequest(backend.baseUrl, '/api/admin/coins/debit', {
      token: ownerToken,
      method: 'POST',
      body: { userId: targetId, amount: 1000, reason: 'Invalid deduction test', idempotencyKey: 'coins-insufficient-1' },
    })
    assert.equal(insufficient.status, 409)
    const invalidAmount = await apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
      token: ownerToken,
      method: 'POST',
      body: { userId: targetId, amount: 1.5, reason: 'Invalid fractional amount', idempotencyKey: 'coins-invalid-amount-1' },
    })
    assert.equal(invalidAmount.status, 400)
    const missingReason = await apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
      token: ownerToken,
      method: 'POST',
      body: { userId: targetId, amount: 1, idempotencyKey: 'coins-missing-reason-1' },
    })
    assert.equal(missingReason.status, 400)
    const reusedKey = await apiRequest(backend.baseUrl, '/api/admin/coins/credit', {
      token: ownerToken,
      method: 'POST',
      body: { ...creditBody, amount: 51 },
    })
    assert.equal(reusedKey.status, 409)

    const history = await apiRequest(backend.baseUrl, `/api/admin/coins/transactions?userId=${targetId}&type=debit&limit=10&offset=0`, { token: ownerToken })
    assert.equal(history.status, 200)
    assert.equal(history.body.data.total, 1)
    assert.deepEqual({
      type: history.body.data.items[0].type,
      amount: history.body.data.items[0].amount,
      previousBalance: history.body.data.items[0].previousBalance,
      newBalance: history.body.data.items[0].newBalance,
      adminId: history.body.data.items[0].adminId,
      reason: history.body.data.items[0].reason,
    }, {
      type: 'DEBIT',
      amount: 25,
      previousBalance: 50,
      newBalance: 25,
      adminId: 'demo-user-alex',
      reason: debitBody.reason,
    })

    const finalDashboard = await apiRequest(backend.baseUrl, '/api/admin/coins/dashboard', { token: ownerToken })
    assert.deepEqual(finalDashboard.body.data, {
      registeredUsers: 2,
      totalCoinsHeld: 1285,
      totalAdminCredited: 60,
      totalAdminDeducted: 25,
      adminAdjustments: 3,
    })
  } finally {
    await stopBackend(backend.child)
  }
})

test('an empty OWNER_EMAIL denies owner status and admin API access', async () => {
  const backend = await startBackend('')
  try {
    const registration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'owner-test', email: 'owner@example.com', password: 'owner-test-password' },
    })
    assert.equal(registration.status, 201)
    const token = registration.body.data.token
    const status = await apiRequest(backend.baseUrl, '/api/users/me', { token })
    assert.equal(status.body.data.isOwnerAdmin, false)
    assert.equal((await apiRequest(backend.baseUrl, '/api/admin/stats', { token })).status, 403)
  } finally {
    await stopBackend(backend.child)
  }
})

test('game results require authentication, belong to the requesting player, and stay pending until settled', async () => {
  const backend = await startBackend('')
  try {
    const login = await apiRequest(backend.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'alex@example.com', password: 'demo-password' },
    })
    assert.equal(login.status, 200)
    const token = login.body.data.token
    const roundResponse = await apiRequest(backend.baseUrl, '/api/game/rounds/current')
    const roundId = roundResponse.body.data.id
    const submitted = await apiRequest(backend.baseUrl, `/api/game/rounds/${roundId}/predictions`, {
      token,
      method: 'POST',
      body: { color: 'Green', amount: 50 },
    })
    assert.equal(submitted.status, 201)
    const predictionId = submitted.body.data.id
    const path = `/api/game/predictions/${predictionId}/result`

    assert.equal((await apiRequest(backend.baseUrl, path)).status, 401)
    const result = await apiRequest(backend.baseUrl, path, { token })
    assert.equal(result.status, 200)
    assert.equal(result.body.data.status, 'pending')
    assert.equal(result.body.data.result, null)

    const otherRegistration = await apiRequest(backend.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'other-player', email: 'other@example.com', password: 'other-test-password' },
    })
    assert.equal(otherRegistration.status, 201)
    assert.equal((await apiRequest(backend.baseUrl, path, { token: otherRegistration.body.data.token })).status, 404)
  } finally {
    await stopBackend(backend.child)
  }
})
