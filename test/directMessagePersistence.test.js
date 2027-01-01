import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDirectMessage,
  getOrCreateDirectConversation,
  mapDirectMessage,
} from '../src/persistence.js'

function fakeDatabase(results) {
  const calls = []
  const answers = [...results]
  const client = {
    async query(text, values = []) {
      calls.push({ text, values })
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [] }
      const answer = answers.shift()
      return { rows: Array.isArray(answer) ? answer : answer ? [answer] : [] }
    },
    release() {},
  }
  return {
    calls,
    async connect() { return client },
  }
}

function conversationRow() {
  return {
    id: '00000000-0000-4000-8000-000000000003',
    created_at: 'created',
    updated_at: 'updated',
    mine_user_id: '00000000-0000-4000-8000-000000000002',
    mine_username: 'Alice',
    mine_display_name: 'Alice',
    other_user_id: '00000000-0000-4000-8000-000000000001',
    other_username: 'BOB',
    other_display_name: 'Bob',
    unread_count: 0,
    last_message_id: null,
  }
}

test('creates exactly the canonical pair and reuses the unique conversation row', async () => {
  const pairIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
  const database = fakeDatabase([
    { id: pairIds[0] },
    undefined,
    { id: '00000000-0000-4000-8000-000000000003' },
    undefined,
    conversationRow(),
  ])
  const result = await getOrCreateDirectConversation({
    id: '00000000-0000-4000-8000-000000000003',
    userId: pairIds[1],
    recipientUsername: 'bob',
  }, database)
  assert.equal(result.created, true)
  assert.equal(result.conversation.participants.length, 2)
  assert.equal(result.conversation.otherUser.username, 'bob')
  assert.deepEqual(database.calls[2].values, [
    '00000000-0000-4000-8000-000000000003',
    pairIds[0],
    pairIds[1],
  ])
  assert.match(database.calls[2].text, /ON CONFLICT \(user_a_id, user_b_id\) DO NOTHING/)
  assert.deepEqual(database.calls[4].values, [
    '00000000-0000-4000-8000-000000000003',
    pairIds[0],
    pairIds[1],
  ])

  const reusedDatabase = fakeDatabase([
    { id: pairIds[0] },
    undefined,
    { id: '00000000-0000-4000-8000-000000000004' },
    undefined,
    { ...conversationRow(), id: '00000000-0000-4000-8000-000000000004' },
  ])
  const reused = await getOrCreateDirectConversation({
    id: '00000000-0000-4000-8000-000000000005',
    userId: pairIds[1],
    recipientUsername: 'bob',
  }, reusedDatabase)
  assert.equal(reused.created, false)
  assert.equal(reused.conversation.id, '00000000-0000-4000-8000-000000000004')
})

test('persists image metadata and maps sender, recipient, reply, and delivery fields', async () => {
  const content = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rWQAAAAASUVORK5CYII=', 'base64')
  const attachment = { contentType: 'image/png', content, byteSize: content.length }
  const database = fakeDatabase([
    { present: true },
    { id: '00000000-0000-4000-8000-000000000006' },
    undefined,
    undefined,
    { user_id: '00000000-0000-4000-8000-000000000001' },
    {
      id: '00000000-0000-4000-8000-000000000006',
      conversation_id: '00000000-0000-4000-8000-000000000003',
      sender_id: '00000000-0000-4000-8000-000000000002',
      client_message_id: '00000000-0000-4000-8000-000000000007',
      sender_name: 'Alice',
      sender_username: 'Alice',
      recipient_username: 'Bob',
      text: 'photo',
      created_at: 'created',
      delivered_at: 'delivered',
      read_at: null,
      deleted_at: null,
      attachment_id: '00000000-0000-4000-8000-000000000008',
      attachment_content_type: 'image/png',
      attachment_content: content,
      reply_to_message_id: null,
    },
  ])
  const result = await createDirectMessage({
    id: '00000000-0000-4000-8000-000000000006',
    attachmentId: '00000000-0000-4000-8000-000000000008',
    conversationId: '00000000-0000-4000-8000-000000000003',
    senderId: '00000000-0000-4000-8000-000000000002',
    clientMessageId: '00000000-0000-4000-8000-000000000007',
    text: 'photo',
    attachment,
  }, database)
  assert.equal(result.created, true)
  assert.equal(result.recipientId, '00000000-0000-4000-8000-000000000001')
  assert.equal(result.message.senderUsername, 'alice')
  assert.equal(result.message.recipientUsername, 'bob')
  assert.equal(result.message.deliveryStatus, 'delivered')
  assert.equal(result.message.attachmentType, 'image')
  assert.ok(result.message.imageDataUrl.startsWith('data:image/png;base64,'))
  assert.match(database.calls[3].text, /INSERT INTO direct_message_attachments/)
  assert.deepEqual(database.calls[3].values.slice(3, 5), ['image/png', content.length])
})

test('rejects message persistence for a non-participant and rolls the transaction back', async () => {
  const database = fakeDatabase([undefined])
  await assert.rejects(() => createDirectMessage({
    conversationId: '00000000-0000-4000-8000-000000000003',
    senderId: '00000000-0000-4000-8000-000000000099',
    clientMessageId: '00000000-0000-4000-8000-000000000007',
    text: 'not authorized',
  }, database), /DIRECT_CONVERSATION_FORBIDDEN/)
  assert.equal(database.calls.at(-1).text, 'ROLLBACK')
})

test('maps deleted reply previews without exposing deleted attachment content', () => {
  const mapped = mapDirectMessage({
    id: '00000000-0000-4000-8000-000000000010',
    conversation_id: '00000000-0000-4000-8000-000000000003',
    sender_id: '00000000-0000-4000-8000-000000000002',
    client_message_id: '00000000-0000-4000-8000-000000000011',
    sender_name: 'Alice',
    sender_username: 'Alice',
    recipient_username: 'Bob',
    text: 'reply',
    created_at: 'created',
    deleted_at: null,
    attachment_id: null,
    reply_to_message_id: '00000000-0000-4000-8000-000000000012',
    reply_sender_name: 'Bob',
    reply_text: '',
    reply_deleted_at: 'deleted',
    reply_attachment_content_type: 'image/png',
    reply_attachment_content: Buffer.from('secret'),
  })
  assert.equal(mapped.replyTo.text, 'This message was deleted')
  assert.equal(mapped.replyTo.imageDataUrl, null)
  assert.equal(mapped.replyTo.deletedAt, 'deleted')
})
