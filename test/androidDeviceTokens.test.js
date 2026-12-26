import test from 'node:test'
import assert from 'node:assert/strict'
import {
  deleteAndroidDeviceTokens,
  getAndroidDeviceTokenSummaryForUsername,
  registerAndroidDeviceToken,
  removeAndroidDeviceToken,
} from '../src/androidDeviceTokens.js'

test('Android token summary counts records without returning token values', async () => {
  let call
  const database = {
    async query(text, values) {
      call = { text, values }
      return { rows: [{ status: 'active', token_count: 3 }] }
    },
  }

  const summary = await getAndroidDeviceTokenSummaryForUsername('raviyadav', database)
  assert.deepEqual(summary, {
    found: true,
    active: true,
    activeAndroidTokenCount: 3,
  })
  assert.match(call.text, /COUNT\(t\.id\)::int AS token_count/)
  assert.doesNotMatch(call.text, /SELECT\s+t\.token/i)
  assert.deepEqual(call.values, ['raviyadav'])
})

test('Android token registration is idempotent for its owner and rejects another owner', async () => {
  const calls = []
  const database = {
    async query(text, values) {
      calls.push({ text, values })
      return { rows: [{ id: 'token-record-id' }] }
    },
  }

  const result = await registerAndroidDeviceToken('user-id', 'private-fcm-token', database)
  assert.deepEqual(result, { id: 'token-record-id' })
  assert.match(calls[0].text, /ON CONFLICT \(token\) DO UPDATE/)
  assert.match(calls[0].text, /WHERE android_device_tokens\.user_id = EXCLUDED\.user_id/)
  assert.deepEqual(calls[0].values.slice(1), ['user-id', 'private-fcm-token'])

  const conflictDatabase = {
    async query() {
      return { rows: [] }
    },
  }
  await assert.rejects(
    registerAndroidDeviceToken('other-user-id', 'private-fcm-token', conflictDatabase),
    (error) => error.code === 'FCM_TOKEN_IN_USE',
  )
})

test('token removal is scoped by both record and authenticated user ID', async () => {
  let call
  const database = {
    async query(text, values) {
      call = { text, values }
      return { rows: [] }
    },
  }

  const result = await removeAndroidDeviceToken('authenticated-user-id', 'token-record-id', database)
  assert.equal(result, null)
  assert.match(call.text, /WHERE id = \$1 AND user_id = \$2/)
  assert.deepEqual(call.values, ['token-record-id', 'authenticated-user-id'])
})

test('invalid-token cleanup uses a parameterized token array and skips empty lists', async () => {
  const calls = []
  const database = {
    async query(text, values) {
      calls.push({ text, values })
      return { rowCount: 2 }
    },
  }

  assert.equal(await deleteAndroidDeviceTokens([], database), 0)
  assert.equal(calls.length, 0)
  assert.equal(await deleteAndroidDeviceTokens(['invalid-one', 'invalid-two'], database), 2)
  assert.match(calls[0].text, /token = ANY\(\$1::text\[\]\)/)
  assert.deepEqual(calls[0].values, [['invalid-one', 'invalid-two']])
})
