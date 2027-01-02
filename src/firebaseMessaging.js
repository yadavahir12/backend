import { createPrivateKey } from 'node:crypto'
import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { config } from './config.js'
import { deleteAndroidDeviceTokens } from './androidDeviceTokens.js'

const APP_NAME = 'otazexplay-android-fcm'
const MAX_BATCH_SIZE = 500
const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
])

export class FirebaseMessagingConfigurationError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'FirebaseMessagingConfigurationError'
    this.code = code
  }
}

function getMessagingClient() {
  if (!config.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new FirebaseMessagingConfigurationError(
      'FCM_NOT_CONFIGURED',
      'Firebase Admin credentials are not configured',
    )
  }

  let serviceAccount
  try {
    serviceAccount = JSON.parse(config.FIREBASE_SERVICE_ACCOUNT_JSON)
  } catch {
    throw new FirebaseMessagingConfigurationError(
      'FCM_CONFIGURATION_INVALID',
      'Firebase Admin credentials are invalid',
    )
  }

  if (!serviceAccount
    || typeof serviceAccount !== 'object'
    || typeof serviceAccount.project_id !== 'string'
    || typeof serviceAccount.client_email !== 'string'
    || typeof serviceAccount.private_key !== 'string') {
    throw new FirebaseMessagingConfigurationError(
      'FCM_CONFIGURATION_INVALID',
      'Firebase Admin credentials are incomplete',
    )
  }

  try {
    createPrivateKey(serviceAccount.private_key)
    const app = getApps().find((item) => item.name === APP_NAME)
      || initializeApp({
        credential: cert(serviceAccount),
        projectId: serviceAccount.project_id,
      }, APP_NAME)
    return getMessaging(app)
  } catch {
    throw new FirebaseMessagingConfigurationError(
      'FCM_CONFIGURATION_INVALID',
      'Firebase Admin credentials are invalid',
    )
  }
}

export function inspectFirebaseAdminInitialization() {
  try {
    getMessagingClient()
    return { initialized: true }
  } catch (error) {
    if (!(error instanceof FirebaseMessagingConfigurationError)) throw error
    return { initialized: false, errorCode: error.code }
  }
}

export async function sendAndroidNotification(
  tokens,
  { title, body, data },
  options = {},
) {
  if (!tokens.length) {
    return { deviceCount: 0, sentCount: 0, failedCount: 0, removedTokenCount: 0 }
  }

  const messaging = options.messaging || getMessagingClient()
  const deleteTokens = options.deleteTokens || deleteAndroidDeviceTokens
  const invalidTokens = []
  let sentCount = 0
  let failedCount = 0

  for (let offset = 0; offset < tokens.length; offset += MAX_BATCH_SIZE) {
    const batch = tokens.slice(offset, offset + MAX_BATCH_SIZE)
    const android = { priority: 'high' }
    const androidNotification = {}
    if (options.androidNotificationTag) androidNotification.tag = options.androidNotificationTag
    if (options.androidNotificationChannelId) androidNotification.channelId = options.androidNotificationChannelId
    if (Object.keys(androidNotification).length) {
      android.notification = androidNotification
    }
    const result = await messaging.sendEachForMulticast({
      tokens: batch,
      notification: { title, body },
      data,
      android,
    })

    sentCount += result.successCount
    failedCount += result.failureCount
    result.responses.forEach((response, index) => {
      if (response.error && INVALID_TOKEN_CODES.has(response.error.code)) {
        invalidTokens.push(batch[index])
      }
    })
  }

  const removedTokenCount = invalidTokens.length
    ? await deleteTokens(invalidTokens)
    : 0

  return {
    deviceCount: tokens.length,
    sentCount,
    failedCount,
    removedTokenCount,
  }
}
