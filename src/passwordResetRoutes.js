import { createHmac, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import {
  changeTemporaryPassword,
  consumePasswordResetRateLimit,
  createPasswordResetRequest,
  getPasswordResetRequest,
  getUserCredentialsById,
  listPasswordResetRequests,
  setTemporaryPassword,
  updatePasswordResetRequestStatus,
} from './persistence.js'
import {
  isValidPassword,
  normalizePasswordResetRequest,
  normalizePasswordResetStatus,
} from './passwordResetRules.js'

const publicMessage = 'If the details match an account, an administrator will review the request.'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function invalidInput(reply, message) {
  return reply.code(400).send({ success: false, error: { code: 'INVALID_INPUT', message } })
}

function notFound(reply) {
  return reply.code(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Password reset request not found' } })
}

function listOptions(query, reply) {
  const status = query.status == null || query.status === '' ? null : normalizePasswordResetStatus(query.status)
  const limit = query.limit == null ? 50 : Number(query.limit)
  const offset = query.offset == null ? 0 : Number(query.offset)
  if ((query.status != null && query.status !== '' && !status)
    || !Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isInteger(offset) || offset < 0 || offset > 2147483647) {
    invalidInput(reply, 'Status, limit, or offset is invalid')
    return null
  }
  return { status, limit, offset }
}

export function registerPasswordResetRoutes(app, {
  database,
  jwtSecret,
  requireOwnerAdmin,
  requirePasswordChangeAuth,
  revokeUserSessions = () => {},
  store = {
    changeTemporaryPassword,
    consumePasswordResetRateLimit,
    createPasswordResetRequest,
    getPasswordResetRequest,
    getUserCredentialsById,
    listPasswordResetRequests,
    setTemporaryPassword,
    updatePasswordResetRequestStatus,
  },
}) {
  app.post('/api/auth/forgot-password', async (request, reply) => {
    const details = normalizePasswordResetRequest(request.body)
    if (!details) return invalidInput(reply, 'Username, a valid registered phone number, and an optional valid email are required')
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    const keyHash = createHmac('sha256', jwtSecret)
      .update(String(request.ip || 'unknown'))
      .digest('hex')
    const rate = await store.consumePasswordResetRateLimit(keyHash, database)
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds))
      return reply.code(429).send({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many password reset requests. Please try again later.' } })
    }
    await store.createPasswordResetRequest(details, database)
    return reply.code(202).send({ success: true, data: { message: publicMessage } })
  })

  app.get('/api/admin/password-requests', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const options = listOptions(request.query || {}, reply)
    if (!options) return
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    const result = await store.listPasswordResetRequests(options, database)
    return { success: true, data: result }
  })

  app.get('/api/admin/password-requests/pending', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const options = listOptions({ ...request.query, status: 'pending' }, reply)
    if (!options) return
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    const result = await store.listPasswordResetRequests(options, database)
    return { success: true, data: result }
  })

  app.get('/api/admin/password-requests/:id', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) return invalidInput(reply, 'A valid password reset request ID is required')
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    const result = await store.getPasswordResetRequest(id, database)
    if (!result) return notFound(reply)
    return { success: true, data: result }
  })

  app.patch('/api/admin/password-requests/:id/status', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const { id } = request.params
    const status = normalizePasswordResetStatus(request.body?.status)
    if (!uuidPattern.test(id) || !status) return invalidInput(reply, 'A valid request ID and status are required')
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    try {
      const result = await store.updatePasswordResetRequestStatus(id, status, request.user.id, database)
      if (!result) return notFound(reply)
      return { success: true, data: result }
    } catch (error) {
      if (error.code === 'INVALID_STATUS_TRANSITION') {
        return reply.code(409).send({ success: false, error: { code: error.code, message: 'That password reset request status transition is not allowed' } })
      }
      if (error.code === 'PHONE_NOT_VERIFIED') {
        return reply.code(409).send({ success: false, error: { code: error.code, message: 'The request must match the user’s currently verified phone number before approval' } })
      }
      if (error.code === '23505') {
        return reply.code(409).send({ success: false, error: { code: 'RESET_ALREADY_IN_PROGRESS', message: 'This user already has an approved password reset request' } })
      }
      throw error
    }
  })

  app.post('/api/admin/password-requests/:id/temporary-password', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) return invalidInput(reply, 'A valid password reset request ID is required')
    const requestedPassword = request.body?.password
    if (requestedPassword !== undefined && !isValidPassword(requestedPassword)) {
      return invalidInput(reply, 'A manually set password must be 8 to 72 UTF-8 bytes')
    }
    if (request.body != null && (typeof request.body !== 'object' || Array.isArray(request.body))) {
      return invalidInput(reply, 'The request body must be a JSON object')
    }
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password reset requests are temporarily unavailable' } })
    }
    const temporaryPassword = requestedPassword || randomBytes(18).toString('base64url')
    const passwordHash = await bcrypt.hash(temporaryPassword, 12)
    try {
      const reset = await store.setTemporaryPassword(id, passwordHash, request.user.id, database)
      revokeUserSessions(reset.userId)
      return {
        success: true,
        data: {
          requestId: id,
          temporaryPassword,
          mustChangePassword: true,
          message: 'Copy this temporary password now. It will not be shown again.',
        },
      }
    } catch (error) {
      const errors = {
        PASSWORD_RESET_NOT_FOUND: [404, 'NOT_FOUND', 'Password reset request not found'],
        PASSWORD_RESET_NOT_APPROVED: [409, 'REQUEST_NOT_APPROVED', 'Approve the request before setting a temporary password'],
        TEMPORARY_PASSWORD_ALREADY_GENERATED: [409, 'TEMPORARY_PASSWORD_ALREADY_GENERATED', 'A temporary password has already been issued for this request'],
        PASSWORD_RESET_USER_NOT_FOUND: [409, 'USER_NOT_FOUND', 'No account is linked to this request'],
        PHONE_NOT_VERIFIED: [409, 'PHONE_NOT_VERIFIED', 'The request no longer matches the user’s currently verified phone number'],
      }
      const known = errors[error.code]
      if (known) return reply.code(known[0]).send({ success: false, error: { code: known[1], message: known[2] } })
      if (error.code === '23505') {
        return reply.code(409).send({ success: false, error: { code: 'RESET_ALREADY_IN_PROGRESS', message: 'This user already has an approved password reset request' } })
      }
      throw error
    }
  })

  app.post('/api/auth/change-temporary-password', { preHandler: requirePasswordChangeAuth }, async (request, reply) => {
    const currentPassword = request.body?.currentPassword
    const newPassword = request.body?.newPassword
    if (!isValidPassword(currentPassword) || !isValidPassword(newPassword)) {
      return invalidInput(reply, 'Current and new passwords must each be 8 to 72 UTF-8 bytes')
    }
    if (!database) {
      return reply.code(503).send({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Password updates are temporarily unavailable' } })
    }
    const user = await store.getUserCredentialsById(request.user.id, database)
    if (!user || !user.must_change_password) {
      return reply.code(409).send({ success: false, error: { code: 'PASSWORD_CHANGE_NOT_REQUIRED', message: 'No temporary password change is pending' } })
    }
    if (!(await bcrypt.compare(currentPassword, user.password_hash))) {
      return reply.code(401).send({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'The current password is incorrect' } })
    }
    const passwordHash = await bcrypt.hash(newPassword, 12)
    try {
      await store.changeTemporaryPassword(request.user.id, user.password_hash, passwordHash, database)
      revokeUserSessions(request.user.id)
    } catch (error) {
      if (error.code === 'PASSWORD_CHANGE_NOT_REQUIRED') {
        return reply.code(409).send({ success: false, error: { code: error.code, message: 'The password has already been changed' } })
      }
      throw error
    }
    return {
      success: true,
      data: { message: 'Password changed. Please sign in again.', reauthenticationRequired: true },
    }
  })
}
