import test from 'node:test'
import assert from 'node:assert/strict'
import { sendPendingAndroidGameResultNotifications } from '../src/androidGameResultNotifications.js'

const outboxNotification = {
  id: 'notification-id',
  user_id: 'user-id',
  round_id: 'round-id',
  result: 'Green',
  round_number: 2050,
}

test('sends the game-result payload to every registered Android device and marks it sent', async () => {
  const calls = []
  await sendPendingAndroidGameResultNotifications({
    claim: async () => [outboxNotification],
    getTokens: async (userId) => {
      calls.push({ type: 'tokens', userId })
      return ['device-one', 'device-two']
    },
    send: async (tokens, notification) => {
      calls.push({ type: 'send', tokens, notification })
      return { sentCount: 2, failedCount: 0, removedTokenCount: 0 }
    },
    markSent: async (id) => calls.push({ type: 'sent', id }),
    retry: async (id) => calls.push({ type: 'retry', id }),
    logger: { warn() {}, error() {} },
  })

  assert.deepEqual(calls[0], { type: 'tokens', userId: 'user-id' })
  assert.deepEqual(calls[1].tokens, ['device-one', 'device-two'])
  assert.deepEqual(calls[1].notification.data, {
    type: 'game_result',
    notificationId: 'notification-id',
    roundId: 'round-id',
    resultReference: 'round-id',
    result: 'Green',
    roundNumber: '2050',
    screen: 'game_history',
  })
  assert.deepEqual(calls[2], { type: 'sent', id: 'notification-id' })
})

test('retries transient FCM failures without marking the notification sent', async () => {
  const calls = []
  await sendPendingAndroidGameResultNotifications({
    claim: async () => [outboxNotification],
    getTokens: async () => ['device-one'],
    send: async () => ({ sentCount: 0, failedCount: 1, removedTokenCount: 0 }),
    markSent: async (id) => calls.push({ type: 'sent', id }),
    retry: async (id) => calls.push({ type: 'retry', id }),
    logger: { warn() {}, error() {} },
  })

  assert.deepEqual(calls, [{ type: 'retry', id: 'notification-id' }])
})
