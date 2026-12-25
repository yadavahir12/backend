import test from 'node:test'
import assert from 'node:assert/strict'
import { isValidProfileAvatarDataUrl, MAX_PROFILE_AVATAR_BYTES } from '../src/profileAvatar.js'

function imageDataUrl(format, bytes) {
  return `data:image/${format};base64,${bytes.toString('base64')}`
}

test('accepts PNG, JPEG, and WebP data URLs with matching image signatures', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00])
  const webp = Buffer.from('RIFF0000WEBP')

  assert.equal(isValidProfileAvatarDataUrl(imageDataUrl('png', png)), true)
  assert.equal(isValidProfileAvatarDataUrl(imageDataUrl('jpeg', jpeg)), true)
  assert.equal(isValidProfileAvatarDataUrl(imageDataUrl('webp', webp)), true)
})

test('rejects unsupported, malformed, mismatched, and oversized avatar data', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const oversized = Buffer.alloc(MAX_PROFILE_AVATAR_BYTES + 1)
  oversized.set(png)

  assert.equal(isValidProfileAvatarDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false)
  assert.equal(isValidProfileAvatarDataUrl('data:image/png;base64,not-base64!'), false)
  assert.equal(isValidProfileAvatarDataUrl(imageDataUrl('jpeg', png)), false)
  assert.equal(isValidProfileAvatarDataUrl(imageDataUrl('png', oversized)), false)
})
