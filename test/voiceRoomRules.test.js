import test from 'node:test'
import assert from 'node:assert/strict'
import { allocateVoiceSeat, buildVoiceSnapshot, isVoiceSessionActive, pruneSpeakingUsers, removeSpeakingUser } from '../src/voiceRoomRules.js'

test('allocates exactly seats 1 through 8 and rejects a ninth speaker', async () => {
  const seats = []
  const assigned = await Promise.all(Array.from({ length: 8 }, (_, index) => Promise.resolve(
    allocateVoiceSeat(seats, { groupId: 'group', userId: `user-${index}`, socketId: `socket-${index}`, now: 1 }),
  )))
  assert.deepEqual(assigned, [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(seats.length, 8)
  assert.throws(() => allocateVoiceSeat(seats, { groupId: 'group', userId: 'user-9', socketId: 'socket-9', now: 1 }), { message: 'VOICE_ROOM_FULL' })
})

test('prevents one user from taking another seat or claiming from a second device', () => {
  const seats = []
  assert.equal(allocateVoiceSeat(seats, { groupId: 'group', userId: 'same-user', socketId: 'socket-a', now: 1 }), 1)
  assert.throws(() => allocateVoiceSeat(seats, { groupId: 'group', userId: 'same-user', socketId: 'socket-b', now: 1 }), { message: 'VOICE_SEAT_IN_USE' })
  assert.throws(() => allocateVoiceSeat(seats, { groupId: 'group', userId: 'same-user', socketId: 'socket-a', seatNumber: 2, now: 1 }), { message: 'VOICE_ALREADY_SEATED' })
  assert.throws(() => allocateVoiceSeat(seats, { groupId: 'group', userId: 'new-user', socketId: 'socket-c', seatNumber: 9, now: 1 }), { message: 'INVALID_VOICE_SEAT' })
})

test('releases expired seats for a later audience member', () => {
  const seats = [{ groupId: 'group', userId: 'departed', socketId: 'old', seatNumber: 1, muted: true, expiresAt: 10 }]
  assert.equal(allocateVoiceSeat(seats, { groupId: 'group', userId: 'new-user', socketId: 'new', now: 11 }), 1)
  assert.equal(seats.length, 1)
  assert.equal(seats[0].userId, 'new-user')
})

test('keeps eight ordered seats and allows an audience larger than seat capacity', () => {
  const seatRows = [{ seatNumber: 2, userId: 'speaker', username: 'speaker', displayName: 'Speaker', muted: false }]
  const roomSockets = Array.from({ length: 24 }, (_, index) => ({
    user: { sub: `listener-${index % 12}`, username: `listener-${index % 12}`, displayName: `Listener ${index % 12}` },
  }))
  roomSockets.push({ user: { sub: 'speaker', username: 'speaker', displayName: 'Speaker' } })
  const snapshot = buildVoiceSnapshot(seatRows, roomSockets, new Set(['speaker']))
  assert.deepEqual(snapshot.seats.map((seat) => seat.seatNumber), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(snapshot.seats[1].speaking, true)
  assert.equal(snapshot.audienceCount, 12)
  assert.equal(snapshot.audience.length, 12)
})

test('rejects expired or missing voice session expirations', () => {
  assert.equal(isVoiceSessionActive(2000, 1000), true)
  assert.equal(isVoiceSessionActive(1000, 1000), false)
  assert.equal(isVoiceSessionActive(Number.NaN, 1000), false)
})

test('removes empty speaking-user sets while preserving active group speakers', () => {
  const speakingUsers = new Map([
    ['empty-after-removal', new Set(['last-speaker'])],
    ['still-active', new Set(['speaker-a', 'speaker-b'])],
  ])

  removeSpeakingUser(speakingUsers, 'empty-after-removal', 'last-speaker')
  removeSpeakingUser(speakingUsers, 'still-active', 'speaker-a')

  assert.equal(speakingUsers.has('empty-after-removal'), false)
  assert.deepEqual([...speakingUsers.get('still-active')], ['speaker-b'])
  removeSpeakingUser(speakingUsers, 'unknown', 'speaker')
  pruneSpeakingUsers(speakingUsers, 'still-active', new Set())
  assert.equal(speakingUsers.has('still-active'), false)
})