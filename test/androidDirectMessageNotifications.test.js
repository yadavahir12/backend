import test from 'node:test'
import assert from 'node:assert/strict'
import { sendAndroidDirectMessageNotification } from '../src/androidDirectMessageNotifications.js'

const message = {
  id: 'message-123',
  text: 'Hello! How are you?',
}

test('sends a personal-message notification to every registered recipient device', async () => {
  let tokenUserId
  let sent
  await sendAndroidDirectMessageNotification({
    senderId: 'sender-id',
    recipientId: 'recipient-id',
    conversationId: 'conversation-id',
    message,
    senderName: 'Ravi',
  }, {
    async getTokens(userId) {
      tokenUserId = userId
      return ['recipient-device-a', 'recipient-device-b']
    },
    async send(tokens, notification, options) {
      sent = { tokens, notification, options }
    },
  })

  assert.equal(tokenUserId, 'recipient-id')
  assert.deepEqual(sent.tokens, ['recipient-device-a', 'recipient-device-b'])
  assert.deepEqual(sent.notification, {
    title: 'Ravi sent you a message',
    body: 'Hello! How are you?',
    data: {
      type: 'personal_message',
      conversationId: 'conversation-id',
      messageId: 'message-123',
      deepLink: '/chat/direct/conversation-id',
    },
  })
  assert.deepEqual(sent.options, {
    androidNotificationChannelId: 'otazexplay_personal_messages',
    androidNotificationTag: 'direct-message-message-123',
  })
})

test('does not notify the sender and falls back to a photo body for image-only messages', async () => {
  let tokenLookups = 0
  let sentNotification
  await sendAndroidDirectMessageNotification({
    senderId: 'same-user',
    recipientId: 'same-user',
    conversationId: 'conversation-id',
    message,
    senderName: 'Ravi',
  }, {
    async getTokens() {
      tokenLookups += 1
      return ['device-token']
    },
    async send() {
      assert.fail('The sender must not receive their own notification.')
    },
  })
  assert.equal(tokenLookups, 0)

  await sendAndroidDirectMessageNotification({
    senderId: 'sender-id',
    recipientId: 'recipient-id',
    conversationId: 'conversation-id',
    message: { ...message, text: '' },
    senderName: 'Ravi',
  }, {
    async getTokens() {
      return ['recipient-device']
    },
    async send(_tokens, notification) {
      sentNotification = notification
    },
  })
  assert.equal(sentNotification.body, 'Sent you a photo')
})

test('notification delivery failures do not escape the message path or log message content', async () => {
  const warnings = []
  await assert.doesNotReject(sendAndroidDirectMessageNotification({
    senderId: 'sender-id',
    recipientId: 'recipient-id',
    conversationId: 'conversation-id',
    message,
    senderName: 'Ravi',
  }, {
    async getTokens() {
      return ['recipient-device']
    },
    async send() {
      throw Object.assign(new Error('private FCM detail'), { code: 'FCM_UNAVAILABLE' })
    },
    logger: {
      warn(...args) {
        warnings.push(args)
      },
    },
  }))
  assert.deepEqual(warnings, [[{ code: 'FCM_UNAVAILABLE' }, 'Android personal message notification delivery failed']])
})
