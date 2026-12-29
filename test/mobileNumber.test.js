import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMobileNumber } from '../src/mobileNumber.js'

test('normalizes common mobile number formatting to a stable unique value', () => {
  assert.equal(normalizeMobileNumber(' +91 (98765) 43210 '), '+919876543210')
  assert.equal(normalizeMobileNumber('0091-98765-43210'), '+919876543210')
  assert.equal(normalizeMobileNumber('9876543210'), '+9876543210')
})

test('rejects invalid mobile number characters and digit counts', () => {
  for (const value of ['', '123456', '1234567890123456', '12abc3456789', '++123456789']) {
    assert.equal(normalizeMobileNumber(value), null, `${value} should be invalid`)
  }
  assert.equal(normalizeMobileNumber(null), null)
})
