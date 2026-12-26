import { matchesOwnerEmail } from './ownerAccess.js'

export function isSessionVersionCurrent(claims, user) {
  const version = Number(user.sessionVersion ?? user.auth_token_version ?? 0)
  if (!Number.isInteger(version) || version < 0) return false
  if (version === 0) return claims.ver === undefined || claims.ver === 0
  return claims.ver === version
}

export function createAuthGuards({ currentUser, ownerEmail }) {
  async function authenticateRequest(request, reply, allowPasswordChange = false) {
    const authentication = await currentUser(request)
    if (!authentication.user) {
      const messages = {
        AUTH_REQUIRED: 'Authentication required',
        TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
        INVALID_TOKEN: 'Your session is invalid. Please sign in again.',
      }
      return reply.code(401).send({
        success: false,
        error: { code: authentication.error, message: messages[authentication.error] },
      })
    }
    request.user = authentication.user
    if (!allowPasswordChange && request.user.mustChangePassword) {
      return reply.code(403).send({
        success: false,
        error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your temporary password before continuing' },
      })
    }
  }

  async function requireAuth(request, reply) {
    return authenticateRequest(request, reply)
  }

  async function requirePasswordChangeAuth(request, reply) {
    return authenticateRequest(request, reply, true)
  }

  async function requireOwnerAdmin(request, reply) {
    await requireAuth(request, reply)
    if (reply.sent) return
    if (!matchesOwnerEmail(request.user.email, ownerEmail)) {
      return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Owner access required' } })
    }
  }

  return { requireAuth, requirePasswordChangeAuth, requireOwnerAdmin }
}
