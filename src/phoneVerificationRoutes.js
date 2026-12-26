import { listPhoneVerificationUsers, setPhoneVerification } from './persistence.js'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function invalidInput(reply, message) {
  return reply.code(400).send({ success: false, error: { code: 'INVALID_INPUT', message } })
}

function unavailable(reply) {
  return reply.code(503).send({
    success: false,
    error: { code: 'DATABASE_UNAVAILABLE', message: 'Phone verification is temporarily unavailable' },
  })
}

export function registerPhoneVerificationRoutes(app, {
  database,
  requireOwnerAdmin,
  store = { listPhoneVerificationUsers, setPhoneVerification },
}) {
  app.get('/api/admin/phone-verifications', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const query = request.query || {}
    const verifiedFilter = query.verified ?? 'false'
    const limit = query.limit == null ? 20 : Number(query.limit)
    const offset = query.offset == null ? 0 : Number(query.offset)
    const search = query.search == null ? '' : query.search
    if (!['true', 'false', 'all'].includes(verifiedFilter)
      || !Number.isInteger(limit) || limit < 1 || limit > 100
      || !Number.isInteger(offset) || offset < 0 || offset > 2147483647
      || typeof search !== 'string' || search.length > 120) {
      return invalidInput(reply, 'Verification filter, search, limit, or offset is invalid')
    }
    if (!database) return unavailable(reply)
    const result = await store.listPhoneVerificationUsers({
      verified: verifiedFilter === 'all' ? null : verifiedFilter === 'true',
      search: search.trim(),
      limit,
      offset,
    }, database)
    return { success: true, data: result }
  })

  app.patch('/api/admin/phone-verifications/:userId', { preHandler: requireOwnerAdmin }, async (request, reply) => {
    const { userId } = request.params
    const verified = request.body?.verified
    if (!uuidPattern.test(userId) || typeof verified !== 'boolean') {
      return invalidInput(reply, 'A valid user ID and boolean verified value are required')
    }
    if (!database) return unavailable(reply)
    try {
      const user = await store.setPhoneVerification(userId, verified, request.user.id, database)
      if (!user) {
        return reply.code(404).send({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found' } })
      }
      return { success: true, data: user }
    } catch (error) {
      if (error.code === 'PHONE_NUMBER_REQUIRED') {
        return reply.code(409).send({
          success: false,
          error: { code: error.code, message: 'The user must add a phone number before it can be verified' },
        })
      }
      throw error
    }
  })
}
