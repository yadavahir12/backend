# OtazexPlay Backend

Fastify REST and Socket.IO backend for the virtual-only OtazexPlay application.

## Runtime

- Node.js 20+
- PostgreSQL for durable mode
- Socket.IO for realtime group events

The current machine does not have PostgreSQL installed, so `npm start` runs in clearly labeled demo-memory mode when `DATABASE_URL` is absent. Demo mode is for local API/UI development only and is not durable.

## Setup

```powershell
Copy-Item .env.example .env
npm install
npm run migrate
npm run seed
npm start
```

Set `DEMO_MODE=false` and a valid `DATABASE_URL` before using a durable environment. The schema is in `schema.sql`; the ordinary `npm run migrate` command applies schema setup and every pending migration. Use it only when the full pending migration set is intended. For only the Personal Messaging migration, use the dedicated procedure below.

For an existing deployment that needs the full pending migration set, run `npm run migrate` with `DATABASE_URL_UNPOOLED` set to the direct PostgreSQL connection string before deploying. The migration runner applies all unapplied SQL files transactionally, including `migrations/20261219_add_voice_room_seats.sql`. Room seats expire after 45 seconds without a heartbeat so process failure cannot reserve seats indefinitely.

For Render, run the service from the `backend` directory with `npm start`, set `DEMO_MODE=false`, provide the runtime PostgreSQL `DATABASE_URL`, and set `CLIENT_URL=https://win-chat-frontend.vercel.app`. Use the pooled PostgreSQL URL for application requests; use a direct URL as `DATABASE_URL_UNPOOLED` for migrations.

Demo login:

- Username: `@alexm`
- Password: `demo-password`

Do not use these credentials outside local development.

## API

- `GET /health` reports process liveness; it does not query PostgreSQL.
- `GET /ready` checks PostgreSQL with `SELECT 1` and returns `503` while the database is unavailable.
- `/api/auth/*`
- `/api/users/*`
- `/api/wallet/*`
- `/api/coin-packages`
- `/api/groups/*`
- `/api/direct-conversations/*`
- `/api/game/*`
- `/api/leaderboard`
- `/api/notifications/*`
- `/api/admin/*`

## Authentication

New registrations use `POST /api/auth/register` with `{ "username": "...", "mobileNumber": "...", "password": "...", "displayName": "..." }`. Mobile numbers may contain an optional `+`, spaces, parentheses, or hyphens and must contain 7–15 digits after formatting is removed. The backend stores a normalized number and rejects duplicates.

The legacy email registration request `{ "username": "...", "email": "...", "password": "...", "displayName": "..." }` remains supported for already-released clients. Login continues to use `POST /api/auth/login` with `{ "username": "<username, email, or mobile number>", "password": "..." }`; email and mobile identifiers are resolved automatically. Existing email/password accounts and password hashes are unchanged.

Before deploying the API change to an existing database, run `npm run migrate` using `DATABASE_URL_UNPOOLED`. The migration makes `users.email` nullable for new mobile accounts and adds a unique nullable `users.mobile_number` column without modifying existing user rows.

## Android push notifications

FCM is configured for Android APK device tokens only. It does not add website, web-push, or APNs delivery. Run `npm run migrate` with `DATABASE_URL_UNPOOLED` set to provision the Android device-token table before enabling the APIs.

Authenticated Android clients can:

- `POST /api/users/me/android-device-tokens` with `{ "token": "...", "platform": "android" }` to register a device. The response returns an opaque token record ID, not the FCM token.
- `DELETE /api/users/me/android-device-tokens/:tokenId` to remove one of the current user's devices.

The owner administrator can send to a user's active Android devices using `POST /api/admin/notifications/android/users/:userId`, or to every active user with a registered Android device using `POST /api/admin/notifications/android/broadcast`. Both accept `{ "title": "...", "body": "...", "data": { "deepLink": "..." } }`; `data` is optional and must contain string values. These routes use the existing owner-admin authorization.

The owner administrator can inspect notification readiness without sending using `GET /api/admin/notifications/android/diagnostics`. It reports whether owner access passed, whether Firebase Admin initializes, and the active Android token count for `raviyadav`; it never returns device tokens or credential values. Firebase SDK initialization does not test remote FCM permissions or send capability.

Set `FIREBASE_SERVICE_ACCOUNT_JSON` in the backend deployment to the Firebase service-account JSON for the Android app's Firebase project. Enable the Firebase Cloud Messaging API and grant the account only the FCM send permission it needs. In Render, add `FIREBASE_SERVICE_ACCOUNT_JSON` as a secret environment variable on the backend service and paste the JSON contents as its value; do not commit a credential file or put credentials in the APK. Rotate the key if it is exposed. Without the credential, the backend starts normally but notification sending returns `503`. Set the existing `OWNER_EMAIL` to the intended administrator account and replace the development `JWT_SECRET` with a strong deployment secret; the send endpoints deny access when `OWNER_EMAIL` is unset or does not match.

FCM requests are sent in sequential batches of at most 500 Android tokens. Only tokens reported as unregistered or invalid by FCM are removed; other delivery failures are reported but retained for retry. Token values and service-account credentials are never included in API responses or application logs.

New persisted personal messages also trigger an Android-only FCM notification to the other conversation participant's registered Android devices. The notification includes the sender's display name and message text, uses the `otazexplay_personal_messages` Android channel, and opens that conversation when tapped. Duplicate message retries do not send another notification; FCM delivery failure does not undo the saved message. No web-push or PWA notification behavior is added.

Group messages accept an optional `replyToMessageId` that must reference a message in the same group. `DELETE /api/groups/:id/messages/:messageId` deletes a message for everyone; only its sender can perform this operation. Deleted messages remain in history as “This message was deleted,” and their reply previews update accordingly. Group members receive `message.created` and `message.deleted` Socket.IO events.

## Private messaging

Private conversations are one-to-one only. PostgreSQL stores the canonical, sorted user pair with a unique constraint, and the participant table is constrained to that pair and exactly two rows. All conversation, message, receipt, reply, and attachment reads check authenticated membership. Private messages are stored separately from group messages.

All REST endpoints below require the existing Bearer-token or session-cookie authentication and use the standard `{ "success": true, "data": ... }` envelope. Message responses preserve the frontend's current fields: `senderUsername`, `recipientUsername`, `senderName`, `text`, `imageDataUrl`, `attachmentType`, `replyTo`, `createdAt`, `deliveredAt`, `readAt`, `deletedAt`, `deliveryStatus`, and `clientMessageId`.

| Method and path | Behavior |
| --- | --- |
| `GET /api/direct-conversations` | List the caller's conversations with `otherUser`, `lastMessage`, and `unreadCount`. |
| `POST /api/direct-conversations` | Create or reuse a conversation. Body: `{ "recipientUsername": "player" }` (a leading `@` is accepted). Returns `201` on create and `200` on reuse. |
| `GET /api/direct-conversations/:conversationId` | Fetch one conversation, only for a participant. |
| `GET /api/direct-conversations/:conversationId/messages?limit=50&before=<messageId>` | Fetch up to 100 messages in chronological order. `before` is an older message ID (an ISO timestamp is also accepted). Fetching marks incoming messages delivered. |
| `POST /api/direct-conversations/:conversationId/messages` | Send text, an image, or both; accepts optional `clientMessageId` and `replyTo: { "id": "..." }`. Repeating a sender/client ID is idempotent. |
| `POST /api/direct-conversations/:conversationId/read` | Mark incoming messages read and return the latest 100 messages with updated receipts. |
| `DELETE /api/direct-conversations/:conversationId/messages/:messageId` | Soft-delete the caller's own message for both participants. |
| `GET /api/direct-message-attachments/:attachmentId` | Return image bytes only to a conversation participant; response is `private, no-store`. |

Example send request, compatible with the implemented `PersonalChat` payload:

```json
{
  "clientMessageId": "c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c01",
  "text": "Hello 👋",
  "imageDataUrl": null,
  "replyTo": null
}
```

Example message response:

```json
{
  "id": "message-uuid",
  "conversationId": "conversation-uuid",
  "clientMessageId": "c0d1a11a-7aa0-4b79-9c2f-8b5b28a14c01",
  "senderId": "sender-uuid",
  "senderUsername": "player",
  "senderName": "Player",
  "recipientUsername": "friend",
  "text": "Hello 👋",
  "imageDataUrl": null,
  "attachmentType": null,
  "createdAt": "2027-01-01T10:00:00.000Z",
  "deliveredAt": null,
  "readAt": null,
  "deliveryStatus": "sent",
  "deletedAt": null,
  "replyTo": null
}
```

Image messages accept PNG, JPEG, or WEBP `imageDataUrl` content up to 1 MiB. The server verifies the encoded bytes and image signature, persists attachment metadata and bytes, and includes the data URL in message responses to keep the current frontend display compatible. The separate attachment endpoint is available for authenticated binary retrieval; deleted-message attachments are removed.

Socket.IO authenticates the existing `handshake.auth.token`. Clients must emit `direct.join` with a conversation UUID after opening a conversation and after every reconnect; the server verifies membership before joining `direct:<conversationId>`. `direct.leave` leaves that room. Sending remains REST-backed; committed REST changes are emitted only to private rooms:

- `message.created`: the frontend-compatible message object.
- `message.delivered`: `{ "conversationId", "messageId", "userId", "deliveredAt" }`.
- `message.read`: `{ "conversationId", "messageId", "userId", "deliveredAt", "readAt" }`.
- `message.deleted`: the updated message object with `deletedAt` set.
- `conversation.updated`: `{ "conversationId" }`, emitted to each participant's authenticated `direct:user:<userId>` room.

Private events are never sent to `group:<groupId>` rooms. Demo-memory mode supports local route/socket tests but is not durable and must not be used in production.

**Frontend integration is still required.** No frontend files were changed in this task, and the current `directMessageService.js` still throws whenever `apiEnabled` is true and uses local storage otherwise. Update that service to call the endpoints above (deriving the sender from the authenticated backend rather than trusting payload usernames), keep mapping the returned data to the existing message shape, and invoke the read endpoint. Update the hooks or their owning page to join/leave the Socket.IO conversation room, handle the five server events, and rejoin after reconnect; currently they only listen for browser storage/custom events. The UI also has no older-history control; it must pass the oldest displayed message ID as `before` to paginate older messages. The existing inline data URL can continue displaying images without frontend changes to image rendering.

The migration is `migrations/20270101_add_direct_messaging.sql`. It is **not** applied by server startup. For a dedicated, single-migration run, first verify the target database identity, take and verify a restorable backup, and test the same command on staging. Set `DATABASE_URL_UNPOOLED` in the operator shell to the confirmed direct PostgreSQL connection (never a pooler), then run:

```powershell
npm run migrate:direct-messaging
```

This command accepts no migration filename or filesystem path. It reads only the named repository migration and does not execute `schema.sql` or other migrations. Set both `DATABASE_URL_UNPOOLED` and `DATABASE_URL_UNPOOLED_HOST`; the latter must be the exact, provider-confirmed hostname for the direct endpoint. In addition to comparing the host pin, the runner accepts only canonical direct endpoint hostname formats for Neon, Supabase, or Render, and port `5432`; aliases, pooler names/ports, and unrecognized providers fail closed. Confirm the endpoint independently in the database provider's console before use. Supporting another provider requires reviewing and adding its canonical direct endpoint format first.

In one transaction, the runner takes a PostgreSQL transaction-scoped advisory lock shared with `npm run migrate`, checks `schema_migrations`, verifies `users.id` is a non-null unique UUID, refuses to proceed if unrecorded direct-messaging objects already exist, executes the selected migration, validates the resulting tables, columns, defaults, indexes, constraints, functions, and triggers, then records the migration name. An already-recorded migration is not executed again; an incomplete schema is reported as an error. On failure it rolls back, which releases the lock. Other migration tooling that does not use this advisory lock is not serialized by these commands.

The ordinary `npm run migrate` command still applies `schema.sql` and every pending migration transactionally; it is not the single-migration procedure above. The dedicated command does not create a backup or prove that a connection is production; verify both independently before use. After staging validation and approval, run the backend with `DEMO_MODE=false` and its normal durable `DATABASE_URL`. The new REST and socket integration tests exercise authenticated users in demo-memory mode; production PostgreSQL behavior still needs staging validation before rollout.

Public profile responses expose display name, username, avatar, bio, level, and follower/following counts; they do not include email or wallet data.

In PostgreSQL mode, game rounds and predictions, follows, notifications, and group memberships use their existing tables. `POST /api/groups/:id/join` joins an active public group; private groups cannot be joined through this endpoint. Coin entry debits and prediction creation are committed together. Game-result settlement and notification creation are not implemented yet.

Voice rooms are attached to existing group chats. Group membership authorizes both the existing persisted text chat and its live room; audience members are not seat-limited and can continue using the same group message feed. Seated clients exchange WebRTC offers and ICE candidates over authenticated Socket.IO events; audience clients are receive-only. Configure a coturn server for reliable connections across restrictive NATs:

- `TURN_URL`: comma-separated `turn:` or `turns:` URLs
- `TURN_SHARED_SECRET`: coturn REST API shared secret; this is never sent to browsers
- `TURN_CREDENTIAL_TTL_SECONDS`: temporary credential lifetime, from 60 to 86400 seconds (default 3600)

Without TURN configuration, clients use a public STUN server; some network pairs will not connect. Socket.IO events include `group.join`, `group.leave`, `typing`, `voice.room.join`, `voice.room.leave`, `voice.seat.join`, `voice.seat.leave`, `voice.seat.mute`, `voice.seat.heartbeat`, `voice.speaking`, `voice.signal`, and the server-emitted `voice.room.updated`, `message.created`, and `message.deleted` events.

## Virtual-only boundary

Coins are in-app points. This backend does not implement real-money betting, cash-out, withdrawal, or payment-to-bet functionality.
Coin packages and wallet activity are read-only; payment initiation, gateway verification, and purchase credits are not implemented.
