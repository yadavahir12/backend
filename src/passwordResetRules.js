export const PASSWORD_RESET_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'completed'])

export function normalizePhoneNumber(value) {
  if (typeof value !== 'string') return null
  const compact = value.trim().replace(/[\s().-]/g, '')
  if (!/^\+[1-9]\d{7,14}$/.test(compact)) return null
  return compact
}

export function normalizePasswordResetRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const username = typeof body.username === 'string' ? body.username.trim() : ''
  const phoneNumber = normalizePhoneNumber(body.phoneNumber)
  if (body.email != null && typeof body.email !== 'string') return null
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!username || username.length > 64 || !phoneNumber || email.length > 254) return null
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return { username, phoneNumber, email: email || null }
}

export function canTransitionPasswordResetRequest(from, to) {
  return (from === 'pending' && ['approved', 'rejected'].includes(to))
    || (from === 'approved' && to === 'completed')
}

export function normalizePasswordResetStatus(value) {
  if (typeof value !== 'string') return null
  const status = value.trim().toLowerCase()
  return PASSWORD_RESET_STATUSES.includes(status) ? status : null
}

export function isValidPassword(value) {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') >= 8 && Buffer.byteLength(value, 'utf8') <= 72
}
