import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_DIRECT_MESSAGE_IMAGE_BYTES,
  parseDirectMessageImageDataUrl,
  toDirectMessageImageDataUrl,
} from '../src/directMessageAttachments.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rWQAAAAASUVORK5CYII=', 'base64')

test('validates supported image data URLs and round-trips attachment content', () => {
  const parsed = parseDirectMessageImageDataUrl(`data:image/png;base64,${png.toString('base64')}`)
  assert.equal(parsed.contentType, 'image/png')
  assert.deepEqual(parsed.content, png)
  assert.equal(parsed.byteSize, png.length)
  assert.equal(toDirectMessageImageDataUrl(parsed.contentType, parsed.content), `data:image/png;base64,${png.toString('base64')}`)
})

test('rejects spoofed, malformed, unsupported, and oversized image data URLs', () => {
  assert.equal(parseDirectMessageImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null)
  assert.equal(parseDirectMessageImageDataUrl('data:image/png;base64,not-base64!'), null)
  assert.equal(parseDirectMessageImageDataUrl(`data:image/jpeg;base64,${png.toString('base64')}`), null)
  assert.equal(parseDirectMessageImageDataUrl(`data:image/png;base64,${Buffer.alloc(MAX_DIRECT_MESSAGE_IMAGE_BYTES + 1, 0x89).toString('base64')}`), null)
})
