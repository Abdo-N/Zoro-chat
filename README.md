# Real-Time Messaging App — CSEN 503

A real-time messaging system built with Node.js/Express + Socket.IO on the
server and React (Vite) on the client, with SQLite storage. It supports 1:1
and group messages over two interchangeable transports (Socket.IO push and
REST polling), with a reliability model of no message loss, no duplication,
and instant catch-up after reconnect.

## Quick start

### Prerequisites

- Node.js 26 (see `.nvmrc`) and npm.
- No other services: the database is a local SQLite file.

### Install and configure

```bash
npm install
npm install --prefix server
npm install --prefix client
cp .env.example .env
```

Set a long random `JWT_SECRET` in `.env` (required for login tokens). The
other variables (`HOST`, `PORT`, `DB_PATH`, `MESSAGE_PAGE_LIMIT`,
`HISTORY_PAGE_LIMIT`) have the defaults shown in `.env.example`; `DB_PATH`
defaults to `server/data/messaging.db`, which is created automatically.

Optional: copy `client/.env.example` to `client/.env.local` and set
`VITE_GIPHY_API_KEY` to enable GIF search in the chat composer.

### Run

```bash
npm run dev
```

This starts both the API/Socket.IO server on port 3000 and the Vite client
on port 5173 (host `0.0.0.0`, API proxied to the server). Open
`http://localhost:5173` — on a phone, use `http://<laptop-lan-ip>:5173` with
both devices on the same hotspot/network.

- `npm start` — server only (port 3000). After `npm run build`, the server
  also serves the built client at `http://<laptop-ip>:3000`; without a build
  it returns a placeholder at `/`, so use the Vite dev URL for the UI.
- `npm run build` — production build of the client into `client/dist`.
- `npm run demo` — builds the client, starts the server, waits for
  `/health`, then prints the LAN URL and a QR code for the phones
  (see `docs/demo-script.md`).
- There are **no seeded accounts**: register from the login screen first
  (username 3–20 letters/digits/underscore, password at least 6 characters).

### Tests

```bash
npm test                                        # client tests (45)
node --test server/test/*.test.js               # server tests
node --test loadtest/overhead.test.js           # overhead tool test
```

## Architecture

One Node process serves Express REST routes and Socket.IO on the same HTTP
server, backed by SQLite (`better-sqlite3`, WAL mode, foreign keys on).
Both transports are only "front doors": they call the same
`server/src/services/messageService.js` (`sendMessage`, `syncForUser`, and
the delete/poll/reaction/pin/read operations), so a message sent over REST
is pushed live to Socket.IO users and vice versa. Nobody writes messages to
the database anywhere else. REST-originated changes reach socket clients
through the shared `createMessageEvents(io)` notifiers in
`server/src/sockets/index.js`.

```text
Phones (React app)                          Laptop (one Node process)
+------------------+  socket.io (WS)      +-----------------------------------+
| socketTransport  |<-------------------->| sockets/ (auth, events, rooms)    |
| restTransport    |--- HTTP polling --->| routes/ (auth, messages, groups,  |
+------------------+                      |          metrics, gifs, prefs)    |
                                          | services/messageService           |
                                          | db/ (better-sqlite3)              |
                                          +-----------------------------------+
```

## Contract

### Message object

Identical over Socket.IO and REST. Core fields (present on every message a
client receives):

- `seq` — server-assigned global order (SQLite AUTOINCREMENT). The only
  ordering key; clients keep the highest seen as `lastSeq`.
- `uuid` — client-generated v4 UUID, UNIQUE in the DB. The dedupe/retry key:
  retries reuse it so a message is stored exactly once.
- `sender_id` — set by the server from the verified JWT, never read from the
  client payload. `sender_name` is not stored; `messagesRepo` adds it via a
  JOIN with `users`.
- `recipient_id` / `group_id` — exactly one is set (1:1 vs group).
- `body` — trimmed text, at most 2000 characters. It may be empty only when
  the message carries an attachment or is a poll (for a poll, `body` is the
  question, 1–200 characters).
- `sent_at` — client timestamp (ISO), display only. `created_at` — server
  timestamp, display only. Ordering always uses `seq`.

Optional fields, present only when applicable:

- `attachment` — `{mimeType, fileName, data}` with `data` base64. Only
  image/GIF/audio types pass server validation (allowlisted MIME types,
  ≤5 MB decoded, and the file's magic bytes must match the declared type).
- `poll` — `{options: [{index, label, votes}], myVote, closed}` for poll
  messages (2–6 unique options of 1–80 chars; no attachment allowed).
- `reactions` — `[{emoji, count, reacted}]` aggregated for the viewing user
  (empty on deleted messages).
- `pinned` — `{pinned_by, pinned_at}` when the message is pinned.
- `deleted` / `deletion_id` — a deleted message is kept as a content-free
  tombstone: `deleted: true`, no body or attachment, and a `deletion_id`
  event cursor used for deletion catch-up (see Reliability rules).

Example (received 1:1 text message):

```json
{
  "seq": 1042,
  "uuid": "5f0c2a9e-7b41-4d3a-9c18-2e6a1b0f44e1",
  "sender_id": 2,
  "sender_name": "belal",
  "recipient_id": 3,
  "group_id": null,
  "body": "hello",
  "sent_at": "2026-11-20T10:15:30.120Z",
  "created_at": "2026-11-20 10:15:30",
  "reactions": []
}
```

Validation rule (server-side, in `messageService`): if
`(recipient_id == null) === (group_id == null)` the send is rejected with
400 — exactly one target is required. The sender must also exist as a
recipient (400) or be a group member (403).

### Transport interface

Both transports implement the same interface, so `ChatScreen` never knows
which one is active; `client/src/api/transportManager.js` wraps the socket
and REST transports and allows switching between them without losing state.

- `connect(token)` — authenticates with the JWT (Socket.IO handshake
  `auth`, or `Authorization: Bearer` for REST). Bad/missing tokens are
  rejected.
- `disconnect()` — closes the connection and stops polling/listeners.
- `selectProtocol('socket.io' | 'REST')` / `protocol` — manager-level
  switching; the choice is persisted in localStorage.
- `send(msg)` → `Promise<message>` — `msg` has `uuid`, exactly one target,
  `body`, `sent_at`, and optionally `attachment`/`poll`. Resolves with the
  stored message (with `seq` assigned) on ack / REST 201 (200 on a UUID
  retry). While offline the message stays in the outbox and is resent with
  the same `uuid` on reconnect, so it cannot be stored twice.
- `sync(afterSeq)` → `Promise<message[]>` — everything visible with
  `seq > afterSeq`, ascending. Every item goes through `addMessage()`.
- `onMessage(cb)` — each new incoming message (live push or poll result).
- `onStatus(cb)` — `'online' | 'offline' | 'reconnecting'`.
- `onError(cb)`, `onGroupCreated(cb)` — transport errors and group events.

### Reliability rules

These give no message loss, no duplication, and instant sync after
reconnect:

- **Send:** the client generates the `uuid`, stores the payload in the
  outbox, then sends it. The current UI adds the message to state only when
  the server confirms (there is no optimistic pending bubble); on failure
  the entry stays in the outbox for retry.
- **Ack:** when the server confirms, the message comes back with `seq`
  assigned, is added to state, and is removed from the outbox.
- **Lost ack / dropped connection:** the outbox is resent on reconnect (or
  the next REST attempt) with the **same `uuid`**. The UNIQUE constraint
  keeps one row and returns the existing message; live broadcast happens
  only when `created` is true, so retries never duplicate.
- **Receive:** every incoming message (live push, sync result, REST poll,
  history page, mutation response) goes through one `addMessage()`, which
  **upserts by `uuid`** and keeps the list sorted by `seq`: unknown UUIDs
  are inserted; known UUIDs are updated in place when poll/pin/reaction
  data changed, or replaced by a deletion tombstone (which is terminal —
  later stale copies cannot resurrect it, and its attachment is stripped).
- **Catch-up:** two cursors cover reconnect. `lastSeq` (highest `seq` seen;
  persisted in localStorage by the socket transport) drives
  `sync(lastSeq)` on every connect. Because a deletion can target an old,
  already-synced message, deletions have their own `deletion_id` cursor,
  replayed via `sync:deletions` (Socket.IO) or
  `GET /api/messages/deletions` (REST). Live pushes arriving during sync
  are harmless because of the UUID upsert.
- **Server safety:** every socket handler is wrapped in try/catch and
  payloads are validated; failures are returned in the ack
  (`{ok: false, error: {code, message}}`) without crashing the connection
  or affecting other clients.

### Socket.IO events

| Event | Direction | Payload | Purpose |
|---|---|---|---|
| `connect` | client → server | `io(url, {auth: {token}})` | JWT handshake; invalid token gives `connect_error`. On success the socket joins `user:<id>` and `group:<id>` for each membership. |
| `message:send` | client → server | `{uuid, recipient_id \| group_id, body, sent_at, attachment?, poll?}` + ack | Ack `{ok: true, message, created}` or `{ok: false, error}`. Same UUID again returns the same message with `created: false`. |
| `message:new` | server → client | `{message}` | Live push to `user:<recipient>` + `user:<sender>` (1:1) or `group:<id>`, only for newly created messages. |
| `sync:request` | client → server | `{afterSeq, limit}` + ack | Catch-up; ack `{ok: true, messages}`. Sent on every (re)connect. |
| `message:delete` | client → server | `{seq}` + ack | Deletes own message (sender only); ack carries the tombstone. |
| `sync:deletions` | client → server | `{afterId, limit}` + ack | Deletion catch-up; ack `{ok: true, messages, nextCursor}`. |
| `message:deleted` | server → client | `{message}` | Tombstone push to the conversation's rooms. |
| `message:updated` | server → client | `{message}` | Poll vote/close, reaction, and pin changes pushed to the conversation's rooms (including REST-originated ones). |
| `group:created` | server → client | `{group}` | Sent to each member's `user:<id>` room; their sockets also join `group:<id>` immediately. |

## REST endpoints

All endpoints are under `/api`. Except where noted, they require
`Authorization: Bearer <jwt>`; the authenticated user id is always taken
from the token, never the body. Errors are `{error: string}` unless noted.

| Method & path | Auth | Description |
|---|---|---|
| `POST /auth/register` `{username, password}` | no | 201 `{token, user}`; 400 invalid, 409 username taken. |
| `POST /auth/login` `{username, password}` | no | 200 `{token, user}`; 401 for unknown user or wrong password (same message). |
| `GET /users` | yes | `{users}` — all users except the caller (may include `avatar_url`). |
| `PUT /users/me/avatar` `{mimeType, data}` | yes | Saves the caller's profile picture; returns `{user}`. |
| `DELETE /users/me/avatar` | yes | Removes the caller's profile picture; returns `{user}`. |
| `GET /users/:id/avatar` | no | Serves the avatar image (404 if none). |
| `POST /messages` `{uuid, recipient_id \| group_id, body, sent_at, attachment?, poll?}` | yes | 201 new / 200 UUID retry, `{message}`. Broadcasts only when new. |
| `GET /messages?after=N&limit=100` | yes | Visible messages with `seq > N`, ascending (polling + catch-up). |
| `GET /messages/deletions?after=<deletionId>` | yes | `{messages, nextCursor}` — visible deletion tombstones after the deletion cursor. |
| `DELETE /messages/:seq` | yes | Sender-only delete; returns the tombstone and broadcasts `message:deleted`. |
| `POST /messages/:seq/polls/votes` `{option_index}` | yes | Cast/change one vote; returns the updated message (`message:updated`). |
| `POST /messages/:seq/polls/close` | yes | Creator-only; returns the updated message. |
| `POST /messages/:seq/reactions` `{emoji, active}` | yes | Toggle a reaction; returns the updated message. |
| `POST /messages/:seq/pin` / `DELETE /messages/:seq/pin` | yes | Pin/unpin; returns the updated message. |
| `GET /pins?with=<userId>` or `?group=<id>` | yes | Pinned messages in one conversation, newest pin first. |
| `GET /messages/search?q=<text>&with=<userId>` or `&group=<id>` | yes | Non-deleted messages in one conversation matching the text (max 50). |
| `PUT /messages/read` `{with \| group, seq}` | yes | Advances the caller's read cursor (never backwards); returns `{lastReadSeq}`. |
| `GET /messages/read-receipts?with=<userId>` or `?group=<id>` | yes | Read cursors of the peer (DM) or group members. |
| `GET /history?with=<userId>&before=<seq>&limit=50` or `?group=<id>…` | yes | Newest-first page + `hasMore`; omit `before` for the latest page. Group history requires membership. |
| `POST /groups` `{name, member_ids}` | yes | 201 `{group}`; creator is always a member, ≥1 other member required. |
| `GET /groups` | yes | `{groups}` the caller belongs to. |
| `POST /groups/:id/members` `{user_id}` | yes | Caller must be a member (403); returns 200 `{group}` and notifies members. |
| `GET /metrics` | no | Server snapshot JSON (see Abdelaziz section). |
| `GET /preferences` / `PUT /preferences` `{theme}` | yes | Per-user UI theme; theme must be a known value (400 otherwise). |
| `GET /gifs/media?url=<giphyMediaUrl>` | yes | Proxies a GIPHY GIF server-side (validates URL/format, ≤5 MB) and returns the GIF bytes as `image/gif`; 400/413/502 on invalid/oversized/upstream errors. |
| `GET /health` (outside `/api`) | no | `{status: "ok"}`. |

## Belal: data layer and REST protocol

### SQLite data layer

- `server/src/db/schema.sql` defines `users`, `groups`, `group_members`,
  and `messages` (global `seq` AUTOINCREMENT, `uuid` UNIQUE, CHECK requiring
  exactly one destination), plus side tables keyed by `message_seq`:
  `message_attachments` (BLOB), `message_deletions` (own AUTOINCREMENT id),
  `message_polls` / `message_poll_options` / `message_poll_votes`,
  `message_pins`, `message_reactions`, `message_read_cursors`, and
  `user_preferences` / `user_profiles`. `server/src/db/index.js` applies the
  schema (idempotent `CREATE TABLE IF NOT EXISTS`), enables WAL and foreign
  keys, and migrates any legacy `message_deletions` table that lacks the
  `id` cursor column.
- `DB_PATH` selects the database file (default `server/data/messaging.db`).
- `usersRepo` returns public user fields (including `avatar_url` when a
  profile picture exists); only `findByUsername` also returns
  `password_hash`, and only for authentication.
- `messagesRepo.insertIfNew()` runs in one transaction: `INSERT OR IGNORE`
  by UUID, and only when a row was actually created are the attachment/poll
  side rows inserted — a retry returns the existing message with
  `created: false`. All reads assemble the message shape (sender name,
  attachment, poll with per-user vote, reactions, pin, tombstone state) in
  `publicMessage()` from a single JOIN query. `getAfterForUser()` and
  `getHistory()` apply the sender/recipient/group-membership visibility
  rule; indexes on `(recipient_id, seq)`, `(group_id, seq)`, and
  `(sender_id, seq)` support sync/history (the group index is measured in
  Abdelaziz's history benchmark below).
- `server/src/index.js` composes the Express routes and Socket.IO on one
  HTTP server (`express.json` limit 8 MB for base64 attachments), passes one
  shared `createMessageEvents(io)` instance to the messages router, and
  starts listening on the configured host/port.

### REST transport

- `client/src/api/restTransport.js` implements the shared transport
  interface over bearer-authenticated HTTP: periodic polling, outbox
  retries with the original UUID, and a persisted deletion cursor merged
  into the same upsert path.
- `client/src/api/history.js` provides the validated history-page request
  used by the chat screen; the selected protocol is loaded/saved via
  `client/src/api/protocolPreference.js`.

### Protocol and overhead comparison

- Socket.IO pushes messages as they arrive; REST polling discovers them on
  the next poll. Poll interval therefore trades REST request overhead
  against receive delay. Both paths use the same message shape, UUID
  deduplication, and server sequence ordering.
- `loadtest/overhead.js` measures REST request/response JSON-body bytes per
  message and idle-poll response bytes per minute. Headers and TCP/IP
  overhead are not included. Recorded run (2026-12-09, single-laptop
  loopback, results in `loadtest/results/rest-overhead.csv`): 20 messages
  averaged **461.65 body-bytes per message** (2,991 request + 6,242
  response bytes total); idle polling at 1000 ms for 60 s made 60 requests
  returning 900 response body-bytes total (**900 bytes/min**, empty-poll
  responses). Repeat from a second device on the team hotspot against the
  server's LAN URL before presenting these as network overhead figures.
- Run the overhead tool with an existing sender account and a recipient
  account: `BASE_URL=http://<server-lan-ip>:3000 SENDER_USERNAME=<sender> SENDER_PASSWORD=<password> RECIPIENT_ID=<recipient-id> node loadtest/overhead.js`.
  Set `MESSAGE_COUNT`, `IDLE_SECONDS`, and `POLL_INTERVAL_MS` to adjust the
  run. Results append to `loadtest/results/rest-overhead.csv`. Use
  disposable test accounts on the trusted team hotspot; credentials are
  sent over HTTP.
- Test the tool locally with `node --test loadtest/overhead.test.js`.

## Abdo: real-time core

### Reliability (killtest)

`loadtest/killtest.js` spins up an in-process server with two simulated
socket clients (`kill-alice` → `kill-bob`), sends 200 numbered messages
while randomly dropping the sender's socket (5% chance per message) and
reconnecting it, and asserts the receiver ends with exactly 200 unique
messages in order. Run it with:

```bash
JWT_SECRET=test-secret node loadtest/killtest.js
```

Recorded run results:

- Sent: 200
- Received: 200
- Lost: 0
- Duplicates: 0
- Order correct: yes

This demonstrates the no-loss / no-duplication guarantee: the
client-generated UUID plus the server's UNIQUE constraint means a retry
after a dropped ack is stored once, and `message:new` is only emitted when
`created` is true, so a reconnect never rebroadcasts a message that was
already delivered.

### Latency results

`loadtest/latency.js` sends 200 messages 100 ms apart and measures arrival
time minus send time, for Socket.IO push and REST polling at 250 / 1000 /
2000 ms intervals. Run it with `JWT_SECRET=test-secret node
loadtest/latency.js` (it uses an ephemeral local server). Recorded run,
2026-12-09, loopback with an in-memory database:

| Protocol | Interval | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) |
|---|---|---|---|---|---|
| socket.io | push | 1.135 | 1 | 2 | 7 |
| REST | 250ms | 11.34 | 8 | 18 | 261 |
| REST | 1000ms | 11.775 | 6 | 12 | 1011 |
| REST | 2000ms | 15.675 | 5 | 9 | 2012 |

Socket.IO is effectively instant (the server pushes on receipt). REST
latency is bounded by the poll interval: the client only learns about a
new message on the next poll, so the maximum approaches one full interval.

### Message flow (for the oral defense)

1. On send, the client builds `{uuid, target, body, sent_at, attachment?,
   poll?}`, stores it in the outbox, and calls `transport.send()`. The
   message enters state only after the server ack returns it with `seq`
   assigned.
2. Socket.IO emits `message:send` with an ack callback; REST POSTs to
   `/api/messages`. Both carry the JWT so the server learns `sender_id`
   from the token, never from the payload.
3. The server validates (body ≤2000 chars and non-empty unless an
   attachment/poll is present, exactly one target, recipient exists /
   sender is a group member; attachments and polls have their own checks),
   then calls `messagesRepo.insertIfNew()`. A fresh UUID gets
   `created=true`; a retry returns the existing row with `created=false`.
4. Only when `created=true` does the server emit `message:new` to
   `user:<recipient>` and `user:<sender>` (1:1) or `group:<id>` (groups).
   This prevents rebroadcasting a duplicate.
5. Every receiver path (push, sync, poll, history, mutation responses)
   calls `addMessage()`, which upserts by `uuid`, sorts by `seq`, and
   updates `lastSeq`.
6. On reconnect the client resends the outbox (same UUIDs), calls
   `sync(lastSeq)`, and replays deletions by deletion cursor
   (`sync:deletions` / `GET /messages/deletions`), catching up everything
   missed while offline. Mutations (poll votes/reaction/pin) likewise
   propagate as full-message `message:updated` pushes that upsert in place.

## Abdelaziz: group features, metrics, and performance evaluation

### Groups and live events

- `server/src/routes/groups.js` implements `POST /groups`, `GET /groups`,
  and `POST /groups/:id/members` (caller must be a member; unknown
  group/user returns 404). On creation, and when a genuinely new member is
  added, it calls `groupEvents.notifyGroupCreated(group)`.
- `server/src/sockets/index.js` (`createGroupEvents`) joins each member's
  sockets to `group:<id>` rooms and emits `group:created` to every member's
  `user:<id>` room; connecting sockets also join their groups' rooms.
  Clients dedupe by group id, so the creator does not get a duplicate entry.
- `client/src/screens/ListScreen.jsx` loads users and groups, subscribes to
  `group:created` so new groups appear without a reload, and provides the
  create-group form (name + member checkboxes) with loading/error feedback.
- `client/src/state/store.jsx` provides the `listUsers` / `listGroups` /
  `createGroup` helpers; `client/src/styles.css` styles the sidebar and
  group form.

### Metrics and monitoring

- `server/src/metrics/metrics.js` counts active socket connections and
  online users, stores messages by protocol (`socket`/`rest`), keeps
  rolling 10-second per-second rates for messages and REST requests, and
  accumulates REST bytes in/out. `snapshot()` returns
  `{active_connections, messages: {socket, rest, total},
  messages_per_sec, rest_requests_per_sec, rest_bytes: {in, out},
  uptime_s, online_users}`.
- `GET /api/metrics` returns that snapshot (no auth, as implemented).
  Socket connect/disconnect and message storage update the counters from
  both transports; REST byte counts come from the messages router
  middleware. Closing one client decrements the connection count and
  affects nobody else.
- `client/src/screens/MetricsScreen.jsx` polls `/api/metrics` every second
  and renders the KPI cards, per-protocol split, REST traffic, and online
  user list.

### Fan-out load test

- `loadtest/common.js` provides shared helpers (`summarize` statistics,
  CSV output) used by the fan-out and other load tests.
- `loadtest/fanout.js` starts its own server process, registers
  `FANOUT_CLIENTS` simulated clients (default 10, max 100), sends
  `FANOUT_MESSAGES` group messages (default 50), measures delivery latency,
  and checks for missing or duplicate deliveries.
- `loadtest/results/fanout.csv` records the measured run:

| Clients | Messages | Expected deliveries | Observed deliveries | Duplicates | Mean latency | p95 latency |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 50 | 500 | 500 | 0 | 0.966 ms | 2.554 ms |

The initial run detected duplicate delivery to the sender. After correcting
group-message emission, all 500 expected deliveries arrived with no
duplicates.

### Message-history performance

- `loadtest/history.js` benchmarks the latest-50 group history query on
  temporary databases with 1,000, 10,000, and 100,000 rows, with and without
  the `idx_msg_group` index, and writes `loadtest/results/history.csv`
  (generated on run; not committed). Recorded results — average query time
  in milliseconds:

| Database rows | Busy group, with index | Busy group, without index | Older group, with index | Older group, without index |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.1756 | 0.1696 | 0.1599 | 0.1937 |
| 10,000 | 0.1471 | 0.1578 | 0.1602 | 0.7116 |
| 100,000 | 0.1666 | 0.1810 | 0.1442 | 5.7212 |

At 100,000 rows, the older-group query was approximately **39.68× faster
with the index**. Every query returned the requested 50 messages.

### Reproducing the performance tests

Run from the repository root:

```bash
node loadtest/fanout.js    # starts its own server; writes loadtest/results/fanout.csv
node loadtest/history.js   # temporary databases only; writes loadtest/results/history.csv
```

## Sameh: authentication and client architecture

- `server/src/auth/index.js` hashes passwords with bcryptjs (cost 10),
  signs seven-day JWTs from `JWT_SECRET`, and verifies bearer tokens for
  REST and the Socket.IO handshake. `server/src/routes/auth.js` exposes
  `POST /auth/register` (201; 400 invalid username/password, 409 duplicate),
  `POST /auth/login` (200; unknown user and wrong password share one 401
  message), `GET /users`, and the avatar endpoints listed above. Password
  hashes are never returned.
- `client/src/state/AuthContext.jsx` (mounted in `main.jsx`) restores the
  saved user/token from localStorage and provides login/register/logout to
  `App.jsx` and `AuthScreen.jsx`; `client/src/api/http.js` adds bearer
  tokens and clears expired sessions on 401.
- `client/src/App.jsx` switches between authentication, conversation list,
  chat, and the server metrics dashboard; signed-in navigation provides
  access to metrics.
- `client/src/api/transportManager.js` exposes the same send/receive
  interface for Socket.IO and REST polling; the chat transport selector
  switches protocols without changing chat state or message format.
- `client/src/screens/ChatScreen.jsx` loads the latest 50 direct or group
  messages from `/api/history` and offers older pages. Live events continue
  to arrive while history is being loaded; UUID-based upsert prevents
  repeated bubbles.
- Group creation updates the local list, and the Socket.IO `group:created`
  event updates other connected members without a page reload.
- Message sync is automatic on every Socket.IO connection/reconnection; it
  is catch-up recovery for missed messages, not a required manual refresh.

## Sameh: scalability test

`loadtest/scalability.js` simulates 5, 10, 25, 50, and 100 clients sending
one direct message per second for 30 seconds, for both Socket.IO and REST
polling, with three runs per setting. It records per-run messages
sent/received, loss, errors, duplicates, mean and p95 delivery latency,
and server-process CPU. The table below is from the committed
`loadtest/results/scalability-full.csv` (a run writes
`loadtest/results/scalability-<RUN_ID>.csv` unless `RESULTS_FILE` is set).

Measured run on the development laptop (13th Gen Intel Core i7-13620H,
Linux), with the server on localhost port 3100 and an isolated in-memory
SQLite database. This is a local synthetic-client result, **not** a
phone/hotspot measurement; repeat on the shared hotspot before presenting
it as network performance. Clients are simulated in one process, and the
REST send/poll cadence is synchronized, so REST latency is sensitive to
that local timing phase. Each run had zero errors, losses, or duplicates.

| Protocol | Clients | Sent/received per run | Mean latency (ms) | Mean p95 latency (ms) | Server CPU (%) |
|---|---:|---:|---:|---:|---:|
| Socket.IO | 5 | 150 / 150 | 1.148 | 2.058 | 0.174 |
| Socket.IO | 10 | 300 / 300 | 0.644 | 1.143 | 0.106 |
| Socket.IO | 25 | 750 / 750 | 1.013 | 1.907 | 0.184 |
| Socket.IO | 50 | 1,500 / 1,500 | 1.443 | 2.612 | 0.300 |
| Socket.IO | 100 | 3,000 / 3,000 | 2.554 | 4.741 | 0.512 |
| REST | 5 | 150 / 150 | 50.770 | 33.290 | 0.387 |
| REST | 10 | 300 / 300 | 54.291 | 36.296 | 0.638 |
| REST | 25 | 750 / 750 | 66.466 | 59.798 | 1.352 |
| REST | 50 | 1,500 / 1,500 | 83.685 | 93.320 | 2.464 |
| REST | 100 | 3,000 / 3,000 | 138.693 | 195.617 | 4.618 |

Run the full benchmark with the server already running:

```bash
node loadtest/scalability.js
```

Set `BASE_URL`, `CLIENT_COUNTS`, `DURATION_SECONDS`, `REPEATS`, `RUN_ID`,
or `RESULTS_FILE` to select a test server, run a short smoke test, or write
results elsewhere. The CPU sampler requires Linux `/proc` and `ss`; set
`SERVER_PID` if it cannot identify the server process automatically.
