import { z } from 'zod'
import {
  FirebaseMessagingConfigurationError,
  inspectFirebaseAdminInitialization,
} from './firebaseMessaging.js'

const tokenRegistrationSchema = z.object({
  token: z.string().trim().min(1).max(4096),
  platform: z.literal('android'),
}).strict()

const notificationSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(1000),
  data: z.record(
    z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/),
    z.string().max(1024),
  ).optional().default({}),
}).strict().superRefine((notification, context) => {
  for (const key of Object.keys(notification.data)) {
    if (key === 'from' || key === 'message_type' || key.startsWith('google.') || key.startsWith('gcm.')) {
      context.addIssue({
        code: 'custom',
        path: ['data', key],
        message: 'This key is reserved by Firebase Cloud Messaging',
      })
    }
  }
  if (Buffer.byteLength(JSON.stringify(notification.data), 'utf8') > 4096) {
    context.addIssue({
      code: 'custom',
      path: ['data'],
      message: 'Notification data must not exceed 4096 bytes',
    })
  }
})

const uuidSchema = z.string().uuid()

function sendValidationError(reply, message) {
  return reply.code(400).send({
    success: false,
    error: { code: 'INVALID_INPUT', message },
  })
}

function sendUnavailableError(reply) {
  return reply.code(503).send({
    success: false,
    error: { code: 'DATABASE_UNAVAILABLE', message: 'Persistent storage is required for Android notifications.' },
  })
}

function sendNotificationError(request, reply, error) {
  const configurationError = error instanceof FirebaseMessagingConfigurationError
  const code = configurationError ? error.code : 'FCM_SEND_FAILED'
  request.log.error({ code }, 'Android notification delivery failed')
  return reply.code(configurationError ? 503 : 502).send({
    success: false,
    error: {
      code,
      message: configurationError
        ? 'Firebase Admin is not configured correctly.'
        : 'Android notification delivery failed.',
    },
  })
}

export function registerFcmRoutes(app, {
  requireAuth,
  requireOwnerAdmin,
  databaseAvailable,
  tokenStore,
  sendNotification,
  inspectFirebaseAdmin = inspectFirebaseAdminInitialization,
}) {
  app.post('/api/users/me/android-device-tokens', { preHandler: requireAuth }, async (request, reply) => {
    if (!databaseAvailable()) return sendUnavailableError(reply)
    const parsed = tokenRegistrationSchema.safeParse(request.body)
    if (!parsed.success) return sendValidationError(reply, 'A valid Android FCM token and platform are required.')

    try {
      const registered = await tokenStore.register(request.user.id, parsed.data.token)
      return reply.code(201).send({ success: true, data: { id: registered.id } })
    } catch (error) {
      if (error.code === 'FCM_TOKEN_IN_USE') {
        return reply.code(409).send({
          success: false,
          error: { code: error.code, message: 'This Android device token is already registered to another user.' },
        })
      }
      throw error
    }
  })

  app.delete('/api/users/me/android-device-tokens/:tokenId', { preHandler: requireAuth }, async (request, reply) => {
    if (!databaseAvailable()) return sendUnavailableError(reply)
    const tokenId = uuidSchema.safeParse(request.params.tokenId)
    if (!tokenId.success) return sendValidationError(reply, 'A valid Android device token ID is required.')

    const removed = await tokenStore.remove(request.user.id, tokenId.data)
    if (!removed) {
      return reply.code(404).send({
        success: false,
        error: { code: 'TOKEN_NOT_FOUND', message: 'Android device token not found.' },
      })
    }
    return { success: true, data: null }
  })

  app.get('/api/admin/notifications/android/diagnostics', { preHandler: requireOwnerAdmin }, async (_request, reply) => {
    if (!databaseAvailable()) return sendUnavailableError(reply)

    const firebaseAdmin = inspectFirebaseAdmin()
    const target = await tokenStore.getSummaryForUsername('raviyadav')
    const hasExpectedAndroidTokenCount = target.activeAndroidTokenCount === 3

    return {
      success: true,
      data: {
        ownerAccess: {
          ownerEmailConfigured: true,
          authenticatedEmailMatchesOwner: true,
        },
        firebaseAdmin,
        targetUser: {
          username: 'raviyadav',
          ...target,
          hasExpectedAndroidTokenCount,
        },
        readyForIndividualNotification:
          firebaseAdmin.initialized && target.found && target.active && hasExpectedAndroidTokenCount,
      },
    }
  })

  app.post('/api/admin/notifications/android/users/:userId', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    if (!databaseAvailable()) return sendUnavailableError(reply)
    const userId = uuidSchema.safeParse(request.params.userId)
    if (!userId.success) return sendValidationError(reply, 'A valid user ID is required.')
    const notification = notificationSchema.safeParse(request.body)
    if (!notification.success) return sendValidationError(reply, 'Notification title, body, or data is invalid.')

    const tokens = await tokenStore.getForUser(userId.data)
    if (!tokens.length) {
      return reply.code(404).send({
        success: false,
        error: { code: 'NO_REGISTERED_TOKENS', message: 'This user has no active Android devices registered.' },
      })
    }

    try {
      const result = await sendNotification(tokens, notification.data)
      return { success: true, data: result }
    } catch (error) {
      return sendNotificationError(request, reply, error)
    }
  })

  app.post('/api/admin/notifications/android/broadcast', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    if (!databaseAvailable()) return sendUnavailableError(reply)
    const notification = notificationSchema.safeParse(request.body)
    if (!notification.success) return sendValidationError(reply, 'Notification title, body, or data is invalid.')

    const tokens = await tokenStore.getAll()
    try {
      const result = await sendNotification(tokens, notification.data)
      return { success: true, data: result }
    } catch (error) {
      return sendNotificationError(request, reply, error)
    }
  })
}
