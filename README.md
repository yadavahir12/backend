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

Set `DEMO_MODE=false` and a valid `DATABASE_URL` before using a durable environment. The schema is in `schema.sql`; migrations require a configured PostgreSQL connection through `npm run migrate`.

For an existing deployment, run `npm run migrate` with `DATABASE_URL_UNPOOLED` set to the direct PostgreSQL connection string before deploying. The migration runner applies all unapplied SQL files transactionally, including `migrations/20261219_add_voice_room_seats.sql`, `migrations/20261226_add_password_reset_requests.sql`, and `migrations/20261226_add_phone_verification.sql`. Room seats expire after 45 seconds without a heartbeat so process failure cannot reserve seats indefinitely.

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
- `/api/game/*`
- `/api/leaderboard`
- `/api/notifications/*`
- `/api/admin/*`

## Password reset requests

New registrations require a phone number. Supply it in international format (for example, `+919876543210`). Phone numbers entered at signup or in profile settings are unverified by default. Users can add, update, or clear their number using `PATCH /api/users/me`; changing it clears any previous verification. Existing registered numbers are preserved by the migration but default to unverified until an owner admin reviews them. Only the exact registered phone number with `phone_verified=true` can qualify a password recovery request. The public request response is the same whether or not the submitted details match an eligible account. No OTP, SMS, WhatsApp, or email delivery is performed.

Admin routes use the existing owner-admin authentication: send the normal session cookie or `Authorization: Bearer <token>` for the configured `OWNER_EMAIL` account. Regular users receive `403`.

| Method | Endpoint | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/auth/forgot-password` | Public | Submit a reset request |
| `GET` | `/api/users/me/profile` | Authenticated user | Read the current phone number and `phoneVerified` state |
| `PATCH` | `/api/users/me` | Authenticated user | Update profile; optional `phoneNumber` uses international format, or `null`/empty string to clear |
| `GET` | `/api/admin/phone-verifications` | Owner admin | Review registered numbers; optional `verified=false\|true\|all`, `search`, `limit` (1–100), and `offset`; defaults to unverified |
| `PATCH` | `/api/admin/phone-verifications/:userId` | Owner admin | Manually verify `{ "verified": true }` or revoke verification with `{ "verified": false }` |
| `GET` | `/api/admin/password-requests` | Owner admin | List requests; optional `status=pending\|approved\|rejected\|completed`, `limit` (1–100), and `offset` |
| `GET` | `/api/admin/password-requests/pending` | Owner admin | List pending requests |
| `GET` | `/api/admin/password-requests/:id` | Owner admin | View request details, including whether a stored phone number matches |
| `PATCH` | `/api/admin/password-requests/:id/status` | Owner admin | Approve, reject, or complete a request |
| `POST` | `/api/admin/password-requests/:id/temporary-password` | Owner admin | Generate or manually set a temporary password for an approved request |
| `POST` | `/api/auth/change-temporary-password` | Authenticated user with a temporary password | Set a new password before using other authenticated routes |

Update or remove the signed-in user’s own recovery phone with the existing profile endpoint:

```json
{
  "phoneNumber": "+919876543210"
}
```

The response includes the private account fields `phoneNumber` and `phoneVerified`. It does not expose them through public profile endpoints. An owner admin first reviews the number and verifies the user’s identity outside the application, then marks the phone verified:

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "11111111-1111-4111-8111-111111111111",
      "phoneNumber": "+919876543210",
      "phoneVerified": false
    }
  }
}
```

```http
PATCH /api/admin/phone-verifications/11111111-1111-4111-8111-111111111111
Authorization: Bearer <owner-admin-token>
Content-Type: application/json
```

```json
{ "verified": true }
```

`GET /api/admin/phone-verifications?verified=false&limit=20&offset=0` returns `{ "success": true, "data": { "items": [{ "id": "11111111-1111-4111-8111-111111111111", "username": "player", "displayName": "Player", "phoneNumber": "+919876543210", "phoneVerified": false, "createdAt": "2026-12-26T09:00:00.000Z" }], "total": 1 } }`. The `PATCH` success response returns the reviewed user with `phoneVerified: true`. A user with no registered phone cannot be verified; changing or clearing a phone resets verification. Phone verification changes are recorded in the existing audit log.

Submit a request:

```json
{
  "username": "player",
  "phoneNumber": "+919876543210",
  "email": "player@example.com"
}
```

Email is optional. Users must first add the number to profile settings and wait for an admin to verify it. The recovery form must use that same number. Success returns HTTP `202` with the same response for matching and non-matching account details:

```json
{
  "success": true,
  "data": {
    "message": "If the details match an account, an administrator will review the request."
  }
}
```

The public endpoint allows five requests per IP per 15-minute window and suppresses duplicate pending requests for the same username and phone number. A request is linked to an account only when the username and exact phone number match a currently verified phone. Admin list responses are `{ "success": true, "data": { "items": [], "total": 0 } }`; request statuses are lowercase `pending`, `approved`, `rejected`, and `completed`. Allowed transitions are pending → approved/rejected and approved → completed. Approval and temporary-password issuance both recheck the current verified phone, so an updated or unverified phone cannot be used to complete an older request. A detail/status response uses this shape:

```json
{
  "success": true,
  "data": {
    "id": "00000000-0000-4000-8000-000000000000",
    "userId": "11111111-1111-4111-8111-111111111111",
    "username": "player",
    "phoneNumber": "+919876543210",
    "email": "player@example.com",
    "status": "pending",
    "requestDate": "2026-12-26T09:00:00.000Z",
    "updatedAt": "2026-12-26T09:00:00.000Z",
    "accountFound": true,
    "phoneMatches": true,
    "temporaryPasswordGeneratedAt": null
  }
}
```

`PATCH /api/admin/password-requests/:id/status` accepts `{ "status": "approved" }`, `{ "status": "rejected" }`, or `{ "status": "completed" }`. Invalid transitions return HTTP `409`.

Only approved requests can receive a temporary password. Send `{}` to generate one, or `{ "password": "manual-password" }` to set one (8–72 UTF-8 bytes). The authorized admin receives the plaintext password once in that response; it is never stored or returned by a read endpoint. Passwords are bcrypt-hashed, existing token versions are revoked, and the user must change the temporary password after login. The temporary-password change body is `{ "currentPassword": "temporary-password", "newPassword": "new-password" }`; after success the user must log in again. The response is `{ "success": true, "data": { "message": "Password changed. Please sign in again.", "reauthenticationRequired": true } }`.

Temporary password response:

```json
{
  "success": true,
  "data": {
    "requestId": "00000000-0000-4000-8000-000000000000",
    "temporaryPassword": "generated-once",
    "mustChangePassword": true,
    "message": "Copy this temporary password now. It will not be shown again."
  }
}
```

Group messages accept an optional `replyToMessageId` that must reference a message in the same group. `DELETE /api/groups/:id/messages/:messageId` deletes a message for everyone; only its sender can perform this operation. Deleted messages remain in history as “This message was deleted,” and their reply previews update accordingly. Group members receive `message.created` and `message.deleted` Socket.IO events.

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
