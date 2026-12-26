import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
const replyMigration = await readFile(new URL('../migrations/20261101_add_message_reply_reference.sql', import.meta.url), 'utf8')
const adminRoundMigration = await readFile(new URL('../migrations/20261105_add_admin_round_management.sql', import.meta.url), 'utf8')
const voiceRoomMigration = await readFile(new URL('../migrations/20261219_add_voice_room_seats.sql', import.meta.url), 'utf8')
const passwordResetMigration = await readFile(new URL('../migrations/20261226_add_password_reset_requests.sql', import.meta.url), 'utf8')
const phoneVerificationMigration = await readFile(new URL('../migrations/20261226_add_phone_verification.sql', import.meta.url), 'utf8')

test('message reply migration matches UUID message IDs and preserves existing messages', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS messages\s*\(\s*id UUID PRIMARY KEY/)
  assert.match(replyMigration, /ADD COLUMN IF NOT EXISTS reply_to_message_id UUID/)
  assert.match(replyMigration, /FOREIGN KEY \(reply_to_message_id\)\s+REFERENCES messages\(id\)\s+ON DELETE SET NULL/)
  assert.match(replyMigration, /FOREIGN KEY \(reply_to_message_id, group_id\)\s+REFERENCES messages\(id, group_id\)/)
  assert.match(replyMigration, /ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ/)
  assert.doesNotMatch(replyMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('admin round migration adds result timestamps and pause state without deleting history', () => {
  assert.match(schema, /result_generated_at TIMESTAMPTZ/)
  assert.match(schema, /paused_at TIMESTAMPTZ/)
  assert.match(adminRoundMigration, /ADD COLUMN IF NOT EXISTS result_generated_at TIMESTAMPTZ/)
  assert.match(adminRoundMigration, /ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ/)
  assert.match(adminRoundMigration, /prevent_finalized_game_result_update/)
  assert.match(adminRoundMigration, /NEW\.result IS DISTINCT FROM OLD\.result/)
  assert.doesNotMatch(adminRoundMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('voice room migration enforces eight seats and one seat per user in each group', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS voice_room_seats/)
  assert.match(schema, /CREATE INDEX IF NOT EXISTS voice_room_seats_expiry_idx/)
  assert.match(voiceRoomMigration, /seat_number BETWEEN 1 AND 8/)
  assert.match(voiceRoomMigration, /PRIMARY KEY \(group_id, seat_number\)/)
  assert.match(voiceRoomMigration, /UNIQUE \(group_id, user_id\)/)
  assert.match(voiceRoomMigration, /expires_at TIMESTAMPTZ NOT NULL/)
  assert.doesNotMatch(voiceRoomMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('password reset migration preserves users and constrains request lifecycle and duplicate requests', () => {
  assert.match(passwordResetMigration, /ADD COLUMN IF NOT EXISTS phone_number TEXT/)
  assert.match(passwordResetMigration, /must_change_password BOOLEAN NOT NULL DEFAULT false/)
  assert.match(passwordResetMigration, /auth_token_version INTEGER NOT NULL DEFAULT 0/)
  assert.match(passwordResetMigration, /CREATE TABLE IF NOT EXISTS password_reset_requests/)
  assert.match(passwordResetMigration, /CHECK \(status IN \('pending', 'approved', 'rejected', 'completed'\)\)/)
  assert.match(passwordResetMigration, /password_reset_requests_pending_identity_idx/)
  assert.match(passwordResetMigration, /password_reset_requests_approved_user_idx/)
  assert.doesNotMatch(passwordResetMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('phone verification migration defaults existing and new accounts to unverified without deleting user data', () => {
  assert.match(schema, /phone_verified BOOLEAN NOT NULL DEFAULT false/)
  assert.match(schema, /users_phone_verification_idx/)
  assert.match(phoneVerificationMigration, /ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT false/)
  assert.match(phoneVerificationMigration, /users_phone_verified_requires_number/)
  assert.match(phoneVerificationMigration, /CHECK \(NOT phone_verified OR phone_number IS NOT NULL\)/)
  assert.match(phoneVerificationMigration, /users_phone_verification_idx/)
  assert.doesNotMatch(phoneVerificationMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})
