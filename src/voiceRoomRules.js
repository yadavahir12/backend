export function allocateVoiceSeat(seats, { groupId, userId, socketId, seatNumber = null, now = Date.now(), leaseMs = 45_000 }) {
  if (seatNumber != null && (!Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 8)) {
    throw new Error('INVALID_VOICE_SEAT')
  }
  for (let index = seats.length - 1; index >= 0; index -= 1) {
    if (seats[index].groupId === groupId && seats[index].expiresAt <= now) seats.splice(index, 1)
  }
  const existing = seats.find((seat) => seat.groupId === groupId && seat.userId === userId)
  if (existing) {
    if (existing.socketId !== socketId) throw new Error('VOICE_SEAT_IN_USE')
    if (seatNumber != null && existing.seatNumber !== seatNumber) throw new Error('VOICE_ALREADY_SEATED')
    existing.expiresAt = now + leaseMs
    return existing.seatNumber
  }
  const occupied = new Set(seats.filter((seat) => seat.groupId === groupId).map((seat) => seat.seatNumber))
  const allocated = seatNumber ?? Array.from({ length: 8 }, (_, index) => index + 1).find((candidate) => !occupied.has(candidate))
  if (!allocated || occupied.has(allocated)) throw new Error('VOICE_ROOM_FULL')
  seats.push({ groupId, userId, socketId, seatNumber: allocated, muted: true, expiresAt: now + leaseMs })
  return allocated
}

export function buildVoiceSnapshot(seatRows, roomSockets, speakingUsers = new Set()) {
  const seatsByNumber = new Map(seatRows.map((seat) => [seat.seatNumber, seat]))
  const seats = Array.from({ length: 8 }, (_, index) => {
    const seat = seatsByNumber.get(index + 1)
    if (!seat) return {
      seatNumber: index + 1,
      userId: null,
      username: null,
      displayName: null,
      avatarUrl: null,
      muted: true,
      speaking: false,
    }
    return { ...seat, speaking: Boolean(seat.userId && speakingUsers.has(seat.userId) && !seat.muted) }
  })
  const seatedIds = new Set(seats.filter((seat) => seat.userId).map((seat) => seat.userId))
  const audience = new Map()
  for (const participant of roomSockets) {
    const userId = participant.user?.sub
    if (userId && !seatedIds.has(userId)) {
      audience.set(userId, {
        userId,
        username: participant.user.username,
        displayName: participant.user.displayName || participant.user.username,
      })
    }
  }
  return { seats, audienceCount: audience.size, audience: [...audience.values()] }
}

export function isVoiceSessionActive(expiresAt, now = Date.now()) {
  return Number.isFinite(expiresAt) && expiresAt > now
}

export function removeSpeakingUser(speakingUsers, groupId, userId) {
  const groupSpeakers = speakingUsers.get(groupId)
  if (!groupSpeakers) return
  groupSpeakers.delete(userId)
  if (groupSpeakers.size === 0) speakingUsers.delete(groupId)
}

export function pruneSpeakingUsers(speakingUsers, groupId, activeSpeakerIds) {
  const groupSpeakers = speakingUsers.get(groupId)
  if (!groupSpeakers) return
  for (const userId of groupSpeakers) {
    if (!activeSpeakerIds.has(userId)) groupSpeakers.delete(userId)
  }
  if (groupSpeakers.size === 0) speakingUsers.delete(groupId)
}