import test from 'node:test'
import assert from 'node:assert/strict'
import { buildVoiceMusicSnapshot, isVoiceMusicOwner, updateVoiceMusicSession } from '../src/voiceMusicRules.js'

test('only the exact authenticated group owner passes the music owner check', () => {
  assert.equal(isVoiceMusicOwner('owner-a', 'owner-a'), true)
  assert.equal(isVoiceMusicOwner('owner-a', 'member-a'), false)
  assert.equal(isVoiceMusicOwner(null, 'owner-a'), false)
})

test('tracks play, pause, resume, and stop with a server-based playback position', () => {
  const playing = updateVoiceMusicSession(null, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'play',
    fileName: 'track.m4a',
    now: 1_000,
  })

  assert.deepEqual(buildVoiceMusicSnapshot(playing, 3_500), {
    groupId: 'group-a',
    ownerId: 'owner-a',
    fileName: 'track.m4a',
    status: 'playing',
    position: 2.5,
    serverTime: 3_500,
  })

  const paused = updateVoiceMusicSession(playing, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'pause',
    position: 2.5,
    now: 3_500,
  })
  assert.equal(buildVoiceMusicSnapshot(paused, 8_000).position, 2.5)

  const resumed = updateVoiceMusicSession(paused, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'resume',
    position: 2.5,
    now: 8_000,
  })
  assert.equal(buildVoiceMusicSnapshot(resumed, 9_000).position, 3.5)

  const stopped = updateVoiceMusicSession(resumed, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'stop',
    now: 9_000,
  })
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.position, 0)
})

test('rejects invalid transitions, owners, filenames, and playback positions', () => {
  assert.throws(() => updateVoiceMusicSession(null, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'pause',
    position: 3,
  }), { message: 'MUSIC_SESSION_NOT_FOUND' })

  const playing = updateVoiceMusicSession(null, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'play',
    fileName: 'track.mp3',
    now: 1_000,
  })

  assert.throws(() => updateVoiceMusicSession(playing, {
    groupId: 'group-a',
    ownerId: 'member-a',
    action: 'pause',
    position: 1,
  }), { message: 'MUSIC_SESSION_NOT_FOUND' })
  assert.throws(() => updateVoiceMusicSession(playing, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'resume',
    position: 1,
  }), { message: 'INVALID_MUSIC_STATE' })
  assert.throws(() => updateVoiceMusicSession(null, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'play',
    fileName: ' ',
  }), { message: 'INVALID_MUSIC_FILE' })
  assert.throws(() => updateVoiceMusicSession(playing, {
    groupId: 'group-a',
    ownerId: 'owner-a',
    action: 'pause',
    position: -1,
  }), { message: 'INVALID_MUSIC_POSITION' })
})
