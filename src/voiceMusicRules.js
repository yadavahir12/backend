const MAX_FILE_NAME_LENGTH = 180
const MAX_POSITION_SECONDS = 24 * 60 * 60
const MUSIC_ACTIONS = new Set(['play', 'pause', 'resume', 'stop'])

export function isVoiceMusicOwner(groupOwnerId, userId) {
  return typeof groupOwnerId === 'string' && typeof userId === 'string' && groupOwnerId === userId
}

function normalizePosition(position) {
  if (!Number.isFinite(position) || position < 0 || position > MAX_POSITION_SECONDS) {
    throw new Error('INVALID_MUSIC_POSITION')
  }
  return position
}

export function updateVoiceMusicSession(current, {
  groupId,
  ownerId,
  action,
  fileName,
  position,
  now = Date.now(),
}) {
  if (!MUSIC_ACTIONS.has(action)) throw new Error('INVALID_MUSIC_ACTION')

  if (action === 'play') {
    const safeFileName = typeof fileName === 'string'
      ? fileName.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_FILE_NAME_LENGTH)
      : ''
    if (!safeFileName) throw new Error('INVALID_MUSIC_FILE')
    return { groupId, ownerId, fileName: safeFileName, status: 'playing', position: 0, updatedAt: now }
  }

  if (!current || current.groupId !== groupId || current.ownerId !== ownerId) {
    if (action === 'stop') {
      return { groupId, ownerId, fileName: null, status: 'stopped', position: 0, updatedAt: now }
    }
    throw new Error('MUSIC_SESSION_NOT_FOUND')
  }

  if (action === 'stop') {
    return { ...current, status: 'stopped', position: 0, updatedAt: now }
  }

  const expectedStatus = action === 'pause' ? 'playing' : 'paused'
  if (current.status !== expectedStatus) throw new Error('INVALID_MUSIC_STATE')

  return {
    ...current,
    status: action === 'pause' ? 'paused' : 'playing',
    position: normalizePosition(position),
    updatedAt: now,
  }
}

export function buildVoiceMusicSnapshot(session, now = Date.now()) {
  if (!session) return null
  const elapsed = session.status === 'playing' ? Math.max(0, now - session.updatedAt) / 1000 : 0
  return {
    groupId: session.groupId,
    ownerId: session.ownerId,
    fileName: session.fileName,
    status: session.status,
    position: Math.min(MAX_POSITION_SECONDS, session.position + elapsed),
    serverTime: now,
  }
}
