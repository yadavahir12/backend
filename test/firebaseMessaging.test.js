import test from 'node:test'
import assert from 'node:assert/strict'
import { sendAndroidNotification } from '../src/firebaseMessaging.js'

test('Android FCM delivery batches at 500 and deletes only definitively invalid tokens', async () => {
  const tokens = Array.from({ length: 501 }, (_, index) => `device-token-${index}`)
  const batches = []
  const deleted = []
  const messaging = {
    async sendEachForMulticast(message) {
      batches.push(message)
      const responses = message.tokens.map((token) => {
        const error = token === 'device-token-0'
          ? { code: 'messaging/server-unavailable' }
          : token === 'device-token-500'
            ? { code: 'messaging/registration-token-not-registered' }
            : null
        return { success: !error, error }
      })
      return {
        responses,
        successCount: responses.filter((response) => response.success).length,
        failureCount: responses.filter((response) => !response.success).length,
      }
    },
  }

  const result = await sendAndroidNotification(
    tokens,
    { title: 'Title', body: 'Body', data: { deepLink: 'otazexplay://home' } },
    {
      messaging,
      async deleteTokens(invalidTokens) {
        deleted.push(...invalidTokens)
        return invalidTokens.length
      },
    },
  )

  assert.deepEqual(batches.map((batch) => batch.tokens.length), [500, 1])
  assert.deepEqual(batches[0].data, { deepLink: 'otazexplay://home' })
  assert.deepEqual(batches[0].android, { priority: 'high' })
  assert.equal('apns' in batches[0], false)
  assert.equal('webpush' in batches[0], false)
  assert.deepEqual(deleted, ['device-token-500'])
  assert.deepEqual(result, {
    deviceCount: 501,
    sentCount: 499,
    failedCount: 2,
    removedTokenCount: 1,
  })
})

test('an empty Android token list avoids Firebase initialization', async () => {
  const result = await sendAndroidNotification([], { title: 'Title', body: 'Body', data: {} })
  assert.deepEqual(result, {
    deviceCount: 0,
    sentCount: 0,
    failedCount: 0,
    removedTokenCount: 0,
  })
})

test('Android notification tags remain scoped to callers that request them', async () => {
  let message
  await sendAndroidNotification(['device-token'], {
    title: 'Title',
    body: 'Body',
    data: { notificationId: 'notification-id' },
  }, {
    messaging: {
      async sendEachForMulticast(value) {
        message = value
        return { responses: [{ success: true }], successCount: 1, failureCount: 0 }
      },
    },
    async deleteTokens() { return 0 },
    androidNotificationTag: 'notification-id',
  })

  assert.deepEqual(message.android, {
    priority: 'high',
    notification: { tag: 'notification-id' },
  })
})

test('Android notifications use the requested channel without changing the existing default', async () => {
  let message
  await sendAndroidNotification(['device-token'], {
    title: 'Title',
    body: 'Body',
    data: { type: 'personal_message' },
  }, {
    messaging: {
      async sendEachForMulticast(value) {
        message = value
        return { responses: [{ success: true }], successCount: 1, failureCount: 0 }
      },
    },
    async deleteTokens() { return 0 },
    androidNotificationChannelId: 'otazexplay_personal_messages',
  })

  assert.deepEqual(message.android, {
    priority: 'high',
    notification: { channelId: 'otazexplay_personal_messages' },
  })
})
