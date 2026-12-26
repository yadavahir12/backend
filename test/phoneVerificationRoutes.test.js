import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { registerPhoneVerificationRoutes } from '../src/phoneVerificationRoutes.js'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ADMIN_ID = '22222222-2222-4222-8222-222222222222'

function createApp() {
  const app = Fastify()
  const calls = []
  const store = {
    listPhoneVerificationUsers: async (filters) => {
      calls.push({ type: 'list', filters })
      return {
        items: [{
          id: USER_ID,
          username: 'player',
          displayName: 'Player',
          phoneNumber: '+919876543210',
          phoneVerified: false,
          createdAt: '2026-12-26T09:00:00.000Z',
        }],
        total: 1,
      }
    },
    setPhoneVerification: async (userId, verified, adminId) => {
      calls.push({ type: 'set', userId, verified, adminId })
      return userId === USER_ID ? {
        id: USER_ID,
        username: 'player',
        phoneNumber: '+919876543210',
        phoneVerified: verified,
      } : null
    },
  }
  const requireOwnerAdmin = async (request, reply) => {
    const token = request.headers.authorization
    if (token === 'Bearer owner-admin') {
      request.user = { id: ADMIN_ID }
      return
    }
    const regular = token === 'Bearer regular-user'
    return reply.code(regular ? 403 : 401).send({
      success: false,
      error: { code: regular ? 'FORBIDDEN' : 'AUTH_REQUIRED', message: 'Admin access required' },
    })
  }
  registerPhoneVerificationRoutes(app, { database: {}, requireOwnerAdmin, store })
  return { app, calls }
}

test('phone verification review and mutations require owner-admin authorization', async (t) => {
  const { app, calls } = createApp()
  t.after(() => app.close())

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/phone-verifications' })).statusCode, 401)
  assert.equal((await app.inject({
    method: 'GET',
    url: '/api/admin/phone-verifications',
    headers: { authorization: 'Bearer regular-user' },
  })).statusCode, 403)
  assert.equal((await app.inject({
    method: 'PATCH',
    url: `/api/admin/phone-verifications/${USER_ID}`,
    headers: { authorization: 'Bearer regular-user' },
    payload: { verified: true },
  })).statusCode, 403)
  assert.equal(calls.length, 0)

  const list = await app.inject({
    method: 'GET',
    url: '/api/admin/phone-verifications?verified=false&search=player&limit=10&offset=20',
    headers: { authorization: 'Bearer owner-admin' },
  })
  assert.equal(list.statusCode, 200)
  assert.equal(list.json().data.items[0].phoneVerified, false)
  assert.deepEqual(calls[0].filters, { verified: false, search: 'player', limit: 10, offset: 20 })

  const verified = await app.inject({
    method: 'PATCH',
    url: `/api/admin/phone-verifications/${USER_ID}`,
    headers: { authorization: 'Bearer owner-admin' },
    payload: { verified: true },
  })
  assert.equal(verified.statusCode, 200)
  assert.equal(verified.json().data.phoneVerified, true)
  assert.deepEqual(calls[1], { type: 'set', userId: USER_ID, verified: true, adminId: ADMIN_ID })
})

test('phone verification routes reject invalid filters and IDs', async (t) => {
  const { app } = createApp()
  t.after(() => app.close())
  const headers = { authorization: 'Bearer owner-admin' }

  const invalidFilter = await app.inject({
    method: 'GET',
    url: '/api/admin/phone-verifications?verified=maybe',
    headers,
  })
  assert.equal(invalidFilter.statusCode, 400)

  const invalidId = await app.inject({
    method: 'PATCH',
    url: '/api/admin/phone-verifications/not-a-uuid',
    headers,
    payload: { verified: true },
  })
  assert.equal(invalidId.statusCode, 400)

  const invalidValue = await app.inject({
    method: 'PATCH',
    url: `/api/admin/phone-verifications/${USER_ID}`,
    headers,
    payload: { verified: 'true' },
  })
  assert.equal(invalidValue.statusCode, 400)
})
