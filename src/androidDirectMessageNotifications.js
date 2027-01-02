import { getAndroidDeviceTokensForUser } from './androidDeviceTokens.js'
import { sendAndroidNotification } from './firebaseMessaging.js'

export async function sendAndroidDirectMessageNotification({
  senderId,
  recipientId,
  conversationId,
  message,
  senderName,
}, {
  getTokens = getAndroidDeviceTokensForUser,
  send = sendAndroidNotification,
  logger = console,
} = {}) {
  if (!recipientId || senderId === recipientId) return

  try {
    const tokens = await getTokens(recipientId)
    if (!tokens.length) return

    const displayName = typeof senderName === 'string' && senderName.trim() ? senderName.trim() : 'Someone'
    const result = await send(tokens, {
      title: `${displayName} sent you a message`,
      body: message.text || 'Sent you a photo',
      data: {
        type: 'personal_message',
        conversationId,
        messageId: message.id,
        deepLink: `/chat/direct/${encodeURIComponent(conversationId)}`,
      },
    }, {
      androidNotificationChannelId: 'otazexplay_personal_messages',
      androidNotificationTag: `direct-message-${message.id}`,
    })
    if (result?.failedCount > result?.removedTokenCount) {
      logger.warn(
        {
          failedCount: result.failedCount,
          removedTokenCount: result.removedTokenCount,
        },
        'Some Android personal message notifications were not delivered',
      )
    }
  } catch (error) {
    logger.warn(
      { code: typeof error?.code === 'string' ? error.code : 'FCM_SEND_FAILED' },
      'Android personal message notification delivery failed',
    )
  }
}
