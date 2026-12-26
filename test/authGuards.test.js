import test from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { createAuthGuards, isSessionVersionCurrent } from '../src/authGuards.js'

test('temporary-password accounts can change their password but cannot access protected routes or admin APIs', async (t) => {
  const app = Fastify()
  const users = new Map([
    ['Bearer temporary-user', { id: 'user-id', email: 'player@example.com', mustChangePassword: true }],
    ['Bearer regular-user', { id: 'regular-id', email: 'regular@example.com', mustChangePassword: false }],
    ['Bearer owner-admin', { id: 'owner-id', email: 'owner@example.com', mustChangePassword: false }],
  ])
  const guards = createAuthGuards({
    ownerEmail: 'OWNER@example.com',
    currentUser: async (request) => {
      const user = users.get(request.headers.authorization)
      return user ? { user } : { error: 'AUTH_REQUIRED' }
    },
  })
  app.get('/protected', { preHandler: guards.requireAuth }, async () => ({ success: true }))
  app.post('/change-password', { preHandler: guards.requirePasswordChangeAuth }, async () => ({ success: true }))
  app.get('/admin', { preHandler: guards.requireOwnerAdmin }, async () => ({ success: true }))
  t.after(() => app.close())

  const temporaryToken = { authorization: 'Bearer temporary-user' }
  const protectedResponse = await app.inject({ method: 'GET', url: '/protected', headers: temporaryToken })
  assert.equal(protectedResponse.statusCode, 403)
  assert.equal(protectedResponse.json().error.code, 'PASSWORD_CHANGE_REQUIRED')
  assert.equal((await app.inject({ method: 'POST', url: '/change-password', headers: temporaryToken })).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: '/admin', headers: temporaryToken })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: '/admin', headers: { authorization: 'Bearer regular-user' } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: '/admin', headers: { authorization: 'Bearer owner-admin' } })).statusCode, 200)
})

test('password reset token versions revoke old sessions while allowing pre-migration tokens', () => {
  assert.equal(isSessionVersionCurrent({}, { sessionVersion: 0 }), true)
  assert.equal(isSessionVersionCurrent({ ver: 0 }, { sessionVersion: 0 }), true)
  assert.equal(isSessionVersionCurrent({ ver: 1 }, { sessionVersion: 0 }), false)
  assert.equal(isSessionVersionCurrent({ ver: 1 }, { sessionVersion: 1 }), true)
  assert.equal(isSessionVersionCurrent({ ver: 0 }, { sessionVersion: 1 }), false)
})
