import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { io } from 'socket.io-client'

const serverPath = fileURLToPath(new URL('../src/server.js', import.meta.url))
const backendDirectory = fileURLToPath(new URL('../', import.meta.url))
const jwtSecret = 'direct-messaging-test-secret-123456'

async function reservePort() {
  const listener = createServer()
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const { port } = listener.address()
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()))
  return port
}

async function startBackend() {
  const port = await reservePort()
  const child = spawn(process.execPath, [serverPath], {
    cwd: backendDirectory,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: '',
      DEMO_MODE: 'true',
      JWT_SECRET: jwtSecret,
      OWNER_EMAIL: '',
    },
    stdio: 'ignore',
  })
  const baseUrl = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Backend exited before becoming ready (${child.exitCode}).`)
    try {
      const response = await fetch(`${baseUrl}/health`)
      if (response.ok) return { child, baseUrl }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  child.kill()
  throw new Error('Backend did not become ready in time.')
}

async function stopBackend(child) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
}

async function apiRequest(baseUrl, path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const contentType = response.headers.get('content-type') || ''
  return {
    status: response.status,
    body: contentType.includes('application/json') ? await response.json() : await response.arrayBuffer(),
    headers: response.headers,
  }
}

function waitForEvent(socket, eventName, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handleEvent)
      reject(new Error(`Timed out waiting for Socket.IO ${eventName}`))
    }, timeoutMs)
    const handleEvent = (value) => {
      if (!predicate(value)) return
      clearTimeout(timer)
      socket.off(eventName, handleEvent)
      resolve(value)
    }
    socket.on(eventName, handleEvent)
  })
}

function socketAck(socket, eventName, value) {
  return new Promise((resolve) => socket.emit(eventName, value, resolve))
}

async function connectSocket(baseUrl, token) {
  const socket = io(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false, autoConnect: false })
  const connected = waitForEvent(socket, 'connect')
  socket.connect()
  await connected
  return socket
}

async function register(baseUrl, username) {
  const result = await apiRequest(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: {
      username,
      email: `${username}@example.test`,
      password: 'valid-test-password',
      displayName: `${username} display`,
    },
  })
  assert.equal(result.status, 201)
  return result.body.data
}

test('authenticated two-user private messaging, receipts, images, socket recovery, and group isolation', { timeout: 60000 }, async () => {
  const backend = await startBackend()
  const sockets = []
  try {
    const alice = await register(backend.baseUrl, 'dm_alice')
    const bob = await register(backend.baseUrl, 'dm_bob')
    const carol = await register(backend.baseUrl, 'dm_carol')

    assert.equal((await apiRequest(backend.baseUrl, '/api/direct-conversations')).status, 401)
    const self = await apiRequest(backend.baseUrl, '/api/direct-conversations', {
      token: alice.token,
      method: 'POST',
      body: { recipientUsername: 'dm_alice' },
    })
    assert.equal(self.status, 400)
    assert.equal(self.body.error.code, 'DIRECT_SELF_MESSAGING')

    const created = await apiRequest(backend.baseUrl, '/api/direct-conversations', {
      token: alice.token,
      method: 'POST',
      body: { recipientUsername: '@dm_bob' },
    })
    assert.equal(created.status, 201)
    const conversation = created.body.data
    assert.equal(conversation.participants.length, 2)
    assert.equal(conversation.otherUser.username, 'dm_bob')
    const reused = await apiRequest(backend.baseUrl, '/api/direct-conversations', {
      token: bob.token,
      method: 'POST',
      body: { recipientUsername: 'DM_ALICE' },
    })
    assert.equal(reused.status, 200)
    assert.equal(reused.body.data.id, conversation.id)
    assert.equal((await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}`, { token: carol.token })).status, 404)
    assert.equal((await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, { token: carol.token })).status, 403)

    const groupResponse = await apiRequest(backend.baseUrl, '/api/groups', {
      token: alice.token,
      method: 'POST',
      body: { name: 'Existing group regression', visibility: 'public' },
    })
    assert.equal(groupResponse.status, 201)
    const groupId = groupResponse.body.data.id
    for (const token of [bob.token, carol.token]) {
      assert.equal((await apiRequest(backend.baseUrl, `/api/groups/${groupId}/join`, { token, method: 'POST', body: {} })).status, 200)
    }

    const aliceSocket = await connectSocket(backend.baseUrl, alice.token)
    const bobSocket = await connectSocket(backend.baseUrl, bob.token)
    const carolSocket = await connectSocket(backend.baseUrl, carol.token)
    sockets.push(aliceSocket, bobSocket, carolSocket)
    for (const [socket, event, payload] of [
      [aliceSocket, 'direct.join', conversation.id],
      [bobSocket, 'direct.join', conversation.id],
      [aliceSocket, 'group.join', groupId],
      [bobSocket, 'group.join', groupId],
      [carolSocket, 'group.join', groupId],
    ]) {
      assert.equal((await socketAck(socket, event, payload)).success, true)
    }

    const privateEventsAtCarol = []
    carolSocket.on('message.created', (message) => {
      if (message.conversationId === conversation.id) privateEventsAtCarol.push(message)
    })
    const firstCreatedEvent = waitForEvent(
      bobSocket,
      'message.created',
      (message) => message.conversationId === conversation.id && message.text === 'Hello 👋',
    )
    const firstConversationUpdate = waitForEvent(
      bobSocket,
      'conversation.updated',
      (update) => update.conversationId === conversation.id,
    )
    const firstDeliveredEvent = waitForEvent(
      bobSocket,
      'message.delivered',
      (receipt) => receipt.conversationId === conversation.id,
    )
    const firstClientMessageId = 'c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c01'
    const first = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, {
      token: alice.token,
      method: 'POST',
      body: { clientMessageId: firstClientMessageId, text: 'Hello 👋', imageDataUrl: null },
    })
    assert.equal(first.status, 201)
    assert.equal(first.body.data.senderUsername, 'dm_alice')
    assert.equal(first.body.data.recipientUsername, 'dm_bob')
    assert.ok(first.body.data.deliveredAt)
    assert.equal((await firstCreatedEvent).id, first.body.data.id)
    assert.equal((await firstConversationUpdate).conversationId, conversation.id)
    await firstDeliveredEvent
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.deepEqual(privateEventsAtCarol, [])

    const duplicateSend = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, {
      token: alice.token,
      method: 'POST',
      body: { clientMessageId: firstClientMessageId, text: 'not sent twice', imageDataUrl: null },
    })
    assert.equal(duplicateSend.status, 200)
    assert.equal(duplicateSend.body.data.id, first.body.data.id)

    const unread = await apiRequest(backend.baseUrl, '/api/direct-conversations', { token: bob.token })
    assert.equal(unread.body.data[0].unreadCount, 1)
    const reply = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, {
      token: bob.token,
      method: 'POST',
      body: {
        clientMessageId: 'c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c02',
        text: 'Reply',
        imageDataUrl: null,
        replyTo: { id: first.body.data.id, senderName: first.body.data.senderName, text: first.body.data.text },
      },
    })
    assert.equal(reply.status, 201)
    assert.equal(reply.body.data.replyTo.id, first.body.data.id)
    assert.equal(reply.body.data.replyTo.text, 'Hello 👋')

    const readReceipt = waitForEvent(
      aliceSocket,
      'message.read',
      (receipt) => receipt.conversationId === conversation.id && receipt.messageId === first.body.data.id,
    )
    const read = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/read`, {
      token: bob.token,
      method: 'POST',
      body: {},
    })
    assert.equal(read.status, 200)
    assert.equal((await readReceipt).userId, bob.user.id)
    assert.ok(read.body.data.find((message) => message.id === first.body.data.id).readAt)
    assert.equal((await apiRequest(backend.baseUrl, '/api/direct-conversations', { token: bob.token })).body.data[0].unreadCount, 0)
    assert.ok((await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, { token: alice.token }))
      .body.data.find((message) => message.id === first.body.data.id).readAt)

    const imageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rWQAAAAASUVORK5CYII='
    const imageMessage = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, {
      token: alice.token,
      method: 'POST',
      body: {
        clientMessageId: 'c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c03',
        text: '',
        imageDataUrl,
      },
    })
    assert.equal(imageMessage.status, 201)
    assert.equal(imageMessage.body.data.imageDataUrl, imageDataUrl)
    assert.ok(imageMessage.body.data.attachmentId)
    const image = await apiRequest(backend.baseUrl, `/api/direct-message-attachments/${imageMessage.body.data.attachmentId}`, { token: bob.token })
    assert.equal(image.status, 200)
    assert.deepEqual(Buffer.from(image.body), Buffer.from(imageDataUrl.split(',')[1], 'base64'))
    assert.equal((await apiRequest(backend.baseUrl, `/api/direct-message-attachments/${imageMessage.body.data.attachmentId}`, { token: carol.token })).status, 404)
    const page = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages?limit=1`, { token: bob.token })
    assert.equal(page.body.data.length, 1)
    const previousPage = await apiRequest(
      backend.baseUrl,
      `/api/direct-conversations/${conversation.id}/messages?limit=1&before=${imageMessage.body.data.id}`,
      { token: bob.token },
    )
    assert.equal(previousPage.body.data[0].id, reply.body.data.id)

    const deniedDelete = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages/${imageMessage.body.data.id}`, {
      token: bob.token,
      method: 'DELETE',
    })
    assert.equal(deniedDelete.status, 403)
    const deletionEvent = waitForEvent(
      bobSocket,
      'message.deleted',
      (message) => message.id === imageMessage.body.data.id,
    )
    const deletedImage = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages/${imageMessage.body.data.id}`, {
      token: alice.token,
      method: 'DELETE',
    })
    assert.equal(deletedImage.status, 200)
    assert.ok(deletedImage.body.data.deletedAt)
    assert.ok((await deletionEvent).deletedAt)
    assert.equal((await apiRequest(backend.baseUrl, `/api/direct-message-attachments/${imageMessage.body.data.attachmentId}`, { token: bob.token })).status, 404)
    const deletedOriginal = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages/${first.body.data.id}`, {
      token: alice.token,
      method: 'DELETE',
    })
    assert.equal(deletedOriginal.status, 200)
    const repliedHistory = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, { token: bob.token })
    assert.equal(repliedHistory.body.data.find((message) => message.id === reply.body.data.id).replyTo.text, 'This message was deleted')

    const groupEvent = waitForEvent(bobSocket, 'message.created', (message) => message.groupId === groupId)
    const carolGroupEvent = waitForEvent(carolSocket, 'message.created', (message) => message.groupId === groupId)
    const groupMessage = await apiRequest(backend.baseUrl, `/api/groups/${groupId}/messages`, {
      token: alice.token,
      method: 'POST',
      body: { text: 'Group chat still works' },
    })
    assert.equal(groupMessage.status, 201)
    assert.equal((await groupEvent).text, 'Group chat still works')
    assert.equal((await carolGroupEvent).text, 'Group chat still works')

    const reconnected = waitForEvent(bobSocket, 'connect', () => true, 10000)
    bobSocket.disconnect()
    bobSocket.connect()
    await reconnected
    assert.equal((await socketAck(bobSocket, 'direct.join', conversation.id)).success, true)
    const afterReconnect = waitForEvent(
      bobSocket,
      'message.created',
      (message) => message.conversationId === conversation.id && message.text === 'after reconnect',
    )
    const reconnectSend = await apiRequest(backend.baseUrl, `/api/direct-conversations/${conversation.id}/messages`, {
      token: alice.token,
      method: 'POST',
      body: {
        clientMessageId: 'c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c04',
        text: 'after reconnect',
        imageDataUrl: null,
      },
    })
    assert.equal(reconnectSend.status, 201)
    assert.equal((await afterReconnect).text, 'after reconnect')
  } finally {
    for (const socket of sockets) socket.disconnect()
    await stopBackend(backend.child)
  }
})
