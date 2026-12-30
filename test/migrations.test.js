import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
const replyMigration = await readFile(new URL('../migrations/20261101_add_message_reply_reference.sql', import.meta.url), 'utf8')
const adminRoundMigration = await readFile(new URL('../migrations/20261105_add_admin_round_management.sql', import.meta.url), 'utf8')
const voiceRoomMigration = await readFile(new URL('../migrations/20261219_add_voice_room_seats.sql', import.meta.url), 'utf8')
const androidDeviceTokensMigration = await readFile(new URL('../migrations/20261226_add_android_device_tokens.sql', import.meta.url), 'utf8')
const mobileNumberMigration = await readFile(new URL('../migrations/20261229_add_mobile_number_auth.sql', import.meta.url), 'utf8')
const diamondWalletMigration = await readFile(new URL('../migrations/20261230_add_diamond_wallets.sql', import.meta.url), 'utf8')
const androidGameResultNotificationMigration = await readFile(new URL('../migrations/20261230_add_android_game_result_notification_outbox.sql', import.meta.url), 'utf8')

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

test('Android device token migration supports multiple devices and constrains platform and ownership', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS android_device_tokens/)
  assert.match(androidDeviceTokensMigration, /id UUID PRIMARY KEY/)
  assert.match(androidDeviceTokensMigration, /user_id UUID NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/)
  assert.match(androidDeviceTokensMigration, /token TEXT NOT NULL UNIQUE/)
  assert.match(androidDeviceTokensMigration, /platform TEXT NOT NULL CHECK \(platform = 'android'\)/)
  assert.match(androidDeviceTokensMigration, /created_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/)
  assert.match(androidDeviceTokensMigration, /updated_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/)
  assert.match(androidDeviceTokensMigration, /android_device_tokens_user_id_idx ON android_device_tokens\(user_id\)/)
  assert.doesNotMatch(androidDeviceTokensMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('mobile authentication migration preserves email accounts and uniquely indexes mobile numbers', () => {
  assert.match(schema, /email TEXT UNIQUE, mobile_number TEXT/)
  assert.match(schema, /users_mobile_number_unique_idx ON users\(mobile_number\)/)
  assert.match(mobileNumberMigration, /ALTER COLUMN email DROP NOT NULL/)
  assert.match(mobileNumberMigration, /ADD COLUMN IF NOT EXISTS mobile_number TEXT/)
  assert.match(mobileNumberMigration, /CREATE UNIQUE INDEX IF NOT EXISTS users_mobile_number_unique_idx ON users\(mobile_number\)/)
  assert.doesNotMatch(mobileNumberMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('Diamond wallet migration creates zero-balance accounts and idempotent win ledger without deleting data', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS diamond_wallets/)
  assert.match(schema, /CREATE TABLE IF NOT EXISTS diamond_transactions/)
  assert.match(diamondWalletMigration, /REFERENCES users\(id\) ON DELETE CASCADE/)
  assert.match(diamondWalletMigration, /balance BIGINT NOT NULL DEFAULT 0 CHECK \(balance >= 0\)/)
  assert.match(diamondWalletMigration, /idempotency_key TEXT NOT NULL UNIQUE/)
  assert.match(diamondWalletMigration, /UNIQUE \(user_id, type, reference_type, reference_id\)/)
  assert.match(diamondWalletMigration, /SELECT id, 0\s+FROM users\s+ON CONFLICT \(user_id\) DO NOTHING/)
  assert.doesNotMatch(diamondWalletMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})

test('Android game-result notification outbox deduplicates per user and round and supports retries', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS android_game_result_notification_outbox/)
  assert.match(androidGameResultNotificationMigration, /UNIQUE \(user_id, round_id\)/)
  assert.match(androidGameResultNotificationMigration, /status TEXT NOT NULL DEFAULT 'pending'/)
  assert.match(androidGameResultNotificationMigration, /locked_until TIMESTAMPTZ/)
  assert.match(androidGameResultNotificationMigration, /WHERE status IN \('pending', 'processing'\)/)
  assert.doesNotMatch(androidGameResultNotificationMigration, /\bDROP\s+TABLE\b|\bTRUNCATE\b|\bDELETE\s+FROM\b/i)
})
