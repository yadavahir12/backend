import { getAndroidDeviceTokensForUser } from './androidDeviceTokens.js'
import { sendAndroidNotification } from './firebaseMessaging.js'
import {
  claimAndroidGameResultNotifications,
  markAndroidGameResultNotificationSent,
  retryAndroidGameResultNotification,
} from './persistence.js'

export async function sendPendingAndroidGameResultNotifications({
  claim = claimAndroidGameResultNotifications,
  getTokens = getAndroidDeviceTokensForUser,
  send = (tokens, notification) => sendAndroidNotification(tokens, notification, {
    androidNotificationTag: notification.data.notificationId,
  }),
  markSent = markAndroidGameResultNotificationSent,
  retry = retryAndroidGameResultNotification,
  logger = console,
} = {}) {
  const notifications = await claim()
  for (const notification of notifications) {
    try {
      const tokens = await getTokens(notification.user_id)
      if (tokens.length) {
        const result = await send(tokens, {
          title: 'Game result is ready',
          body: `Round ${notification.round_number} result: ${notification.result}`,
          data: {
            type: 'game_result',
            notificationId: notification.id,
            roundId: notification.round_id,
            resultReference: notification.round_id,
            result: notification.result,
            roundNumber: String(notification.round_number),
            screen: 'game_history',
          },
        })
        if (result.failedCount > result.removedTokenCount) {
          await retry(notification.id)
          logger.warn({ notificationId: notification.id }, 'Android game result notification will be retried')
          continue
        }
      }
      await markSent(notification.id)
    } catch (error) {
      await retry(notification.id)
      logger.error({ error, notificationId: notification.id }, 'Unable to send Android game result notification')
    }
  }
}
