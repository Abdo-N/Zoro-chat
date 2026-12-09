## Contract

### Message object

Identical over socket.io and REST.

#### Identity
- `uuid`: v4 UUID made by the client before sending. The server uses it to recognize retries and keep exactly one copy (UNIQUE in the DB).

#### Routing
- `sender_id`: set by the server from the verified JWT, never read from the client payload (prevents impersonation). Present in messages clients **receive**, but not part of the payload they **send**.
- `sender_name`: not stored in `messages`; added by `messagesRepo` via a JOIN with `users`, so socket and REST both get it.
- `recipient_id`: user id for 1:1 messages; `null` for group messages.
- `group_id`: group id for group messages; `null` for 1:1 messages.

#### Content
- `body`: trimmed, 1 to 2000 characters. Checked on the client for fast feedback and on the server as the real guard.

#### Time and order
- `seq`: assigned by the server (SQLite AUTOINCREMENT), one global counter. `null` on the client while the message is still sending; a number means sent. After a reconnect the client asks for everything with `seq` greater than its last seen one.
- `sent_at`: client clock (ISO). Display only, not used for ordering because phone clocks can be wrong.
- `created_at`: server clock. Display only, ordering always uses `seq`.

#### Example (1:1 message, pending on the sender's phone)

```json
{
  "seq": null,
  "uuid": "5f0c2a9e-7b41-4d3a-9c18-2e6a1b0f44e1",
  "sender_id": 2,
  "sender_name": "belal",
  "recipient_id": 3,
  "group_id": null,
  "body": "hello",
  "sent_at": "2026-11-20T10:15:30.120Z",
  "created_at": null
}
```

- `seq` and `created_at` are `null` because only the server fills them in. Once the ack arrives, both are set and the bubble flips to "sent".
- `sender_id` and `sender_name` are filled locally only so the phone can draw its own bubble as "mine". They are **not** part of the payload sent to the server, which takes the sender from the JWT.
- A group message swaps the targets: `recipient_id: null`, `group_id: 7`.

#### Validation rule
Exactly one of `recipient_id` / `group_id` must be set:

    if ((recipient_id == null) === (group_id == null)) {
      throw new ServiceError(400, 'exactly one target required');
    }
    // otherwise continue; a passing check throws nothing

### Transport interface

Both transports (socket.io and REST polling) implement exactly this, so `ChatScreen` never knows which one is active.

- `connect(token)`: opens the connection and authenticates with the JWT (socket: in the handshake `auth`; REST: `Authorization: Bearer` header). The server learns who the user is from it, so `sender_id` is never taken from the payload. A bad or missing token is rejected.
- `disconnect()`: closes the connection and stops any polling or listeners. Called on logout.
- `send(msg) -> Promise<message>`: `msg` has `uuid`, the target (`recipient_id` or `group_id`), `body`, `sent_at`. Resolves when the server confirms (socket ack, or REST 201/200) with the stored message, where `seq` is now filled in. While offline it stays in the outbox with `seq = null` ("sending...") and is resent with the same `uuid` on reconnect, so it can't be stored twice.
- `sync(afterSeq) -> Promise<message[]>`: asks for everything with `seq` greater than the client's highest seen `seq`. Returns a list in `seq` order, only messages the user may see. Every item goes through `addMessage()`, which ignores known `uuid`s.
- `onMessage(cb)`: registers a callback called with each new incoming message (live push or poll result).
- `onStatus(cb)`: registers a callback called with `'online'`, `'offline'` or `'reconnecting'`. The UI shows it in the connection status bar.

### Reliability rules

These rules give us no message loss, no duplication, and instant sync after reconnect.

- **Send:** the client generates the `uuid`, shows the bubble immediately as "sending..." (`seq = null`), stores the message in the outbox, then sends it.
- **Ack:** when the server confirms, the message comes back with `seq` filled in. The bubble flips to "sent" and the entry is removed from the outbox.
- **Lost ack or dropped connection:** the outbox is resent on reconnect (or on the next REST attempt) with the **same `uuid`**. The server's UNIQUE constraint on `uuid` keeps one row and returns the existing message, so a retry can never create a second copy.
- **Receive:** every incoming message (live push, sync result, REST poll, history page) goes through one `addMessage()` function. It ignores a `uuid` it already has and keeps the list sorted by `seq`.
- **Catch-up:** the client keeps `lastSeq` (the highest `seq` seen, saved in localStorage). On every connect it calls `sync(lastSeq)`. A live push arriving during the sync is harmless because of the `uuid` dedupe.
- **Server safety:** every socket handler is wrapped in try/catch and payloads are validated, so one bad client can't affect others.

### socket.io events

| Event | Direction | Payload | Purpose |
|---|---|---|---|
| `connect` | client to server | `io(url, {auth:{token}})` | JWT in the handshake. The server middleware verifies it; an invalid token gives `connect_error`. On success the socket joins `user:<id>` and `group:<id>` for each membership. |
| `message:send` | client to server | `{uuid, recipient_id \| group_id, body, sent_at}` + ack callback | Sends a message. Ack returns `{ok:true, message}` or `{ok:false, error}`. The same `uuid` sent again returns the same message. |
| `message:new` | server to client | `{message}` | Live push. Delivered to room `user:<recipient>` and `user:<sender>` (so the sender's other devices update), or to `group:<id>`. |
| `sync:request` | client to server | `{after_seq}` + ack callback | Catch-up. Ack returns `{messages:[...]}`. The client sends it on every `connect` event, including the first. |
| `group:created` | server to client | `{group}` | Sent to each member's `user:<id>` room; their sockets also join `group:<id>` immediately. |
| `error:notice` | server to client | `{code, message}` | Non-fatal problems (e.g. a malformed payload). Never crashes the connection. |

## Belal: Data layer and REST protocol

### SQLite data layer

- `server/src/db/schema.sql` defines users, groups, group memberships, and messages. Message `seq` is the server-assigned global order; `uuid` is unique for retry deduplication; a CHECK constraint requires exactly one direct or group destination.
- `server/src/db/index.js` enables WAL and foreign-key enforcement before applying the schema. `DB_PATH` can select a database file; the default is `server/data/messaging.db`.
- `server/src/index.js` composes the configured Express API routes and Socket.IO events, attaches both to the same HTTP server, and starts listening on the configured host and port.
- `usersRepo` returns public user fields for lookups and listings; only `findByUsername` includes `password_hash` for authentication.
- `messagesRepo.insertIfNew()` inserts once per UUID and returns the stored row with the sender name. `getAfterForUser()` applies the sender/recipient/group-membership visibility rule in ascending `seq` order. `getHistory()` returns the newest page first and indicates whether older rows remain.
- Message, recipient, group, and sender indexes support sync and history lookups. `EXPLAIN QUERY PLAN` confirmed direct history uses `idx_msg_sender` and group history uses `idx_msg_group`.

### REST endpoints

- `POST /api/messages` accepts the message UUID, one target, body, and client `sent_at`. The authenticated user ID is supplied by the server-side auth middleware, never by the request body. It returns `201` for a new message and `200` for a retry with an existing UUID.
- `GET /api/messages?after=N&limit=100` returns only messages visible to the authenticated user, in ascending sequence order, for polling and reconnect catch-up.
- `GET /api/history?with=<userId>&before=<seq>&limit=50` and `GET /api/history?group=<id>&before=<seq>&limit=50` return a newest-first page and `hasMore`; omit `before` to fetch the latest page. Group history requires membership.
- `client/src/api/restTransport.js` implements the shared transport methods using bearer-authenticated requests, periodic polling, and retries of the outbox using the original UUID.
- `client/src/api/history.js` provides a validated, bearer-authenticated history-page request for the chat screen. The selected transport is loaded from and saved to local storage through `client/src/api/protocolPreference.js`.
- Server tests can be run with `node --test server/test/*.test.js`; client tests use `npm test --prefix client`. The root `npm test` command currently runs client tests only.

### Protocol and overhead comparison

- Socket.IO pushes messages as they arrive; REST polling discovers them on the next poll. Poll interval therefore trades REST request overhead against receive delay. Both paths use the same message shape, UUID deduplication, and server sequence ordering.
- `loadtest/overhead.js` measures REST request/response JSON-body bytes per message and idle-poll response bytes per minute. Run it from a second device on the team hotspot against the server's LAN URL; headers and TCP/IP overhead are not included. No hotspot measurements are claimed until the team runs it.
- Run the overhead tool with an existing sender account and a recipient account: `BASE_URL=http://<server-lan-ip>:3000 SENDER_USERNAME=<sender> SENDER_PASSWORD=<password> RECIPIENT_ID=<recipient-id> node loadtest/overhead.js`. Set `MESSAGE_COUNT`, `IDLE_SECONDS`, and `POLL_INTERVAL_MS` to adjust the run. Results append to `loadtest/results/rest-overhead.csv`. Use disposable test accounts on the trusted team hotspot; credentials are sent over HTTP.
- Test the tool locally with `node --test loadtest/overhead.test.js`.

## Abdo: Real-time core

### Reliability (killtest)

`loadtest/killtest.js` sends 200 numbered messages from one phone to another while randomly dropping the sender's socket (5% chance per message) and reconnecting it. The receiver must end with exactly 200 unique messages in order.

Results:
- Sent: 200
- Received: 200
- Lost: 0
- Duplicates: 0
- Order correct: yes

This proves the no-loss / no-duplication guarantee: the client-generated UUID plus the server's UNIQUE constraint means a retry after a dropped ack is stored once, and `message:new` is only emitted when `created` is true, so a reconnect never rebroadcasts a message that was already delivered.

### Latency results

`loadtest/latency.js` sends 200 messages 100ms apart and measures arrival time minus send time, for socket.io push and REST polling at 250 / 1000 / 2000ms intervals:

| Protocol | Interval | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) |
|---|---|---|---|---|---|
| socket.io | push | 1.235 | 1 | 2 | 9 |
| REST | 250ms | 5.455 | 4 | 7 | 254 |
| REST | 1000ms | 8.32 | 3 | 6 | 1005 |
| REST | 2000ms | 13.235 | 3 | 8 | 2005 |

socket.io is effectively instant (the server pushes on receipt). REST latency is bounded by the poll interval: the client only learns about a new message on the next poll, so the maximum approaches one full interval.

### Message flow (for the oral defense)

1. User taps Send. The client builds `{uuid, target, body, sent_at}`, shows the bubble as "sending...", stores it in the outbox, and calls `transport.send()`.
2. `socket.io` emits `message:send` with an ack callback; `REST` POSTs to `/api/messages`. Both carry the JWT so the server learns `sender_id` from the token, never from the payload.
3. The server validates (body 1-2000 chars, exactly one target, recipient exists / sender is group member), then calls `messagesRepo.insertIfNew()`. A fresh UUID gets `created=true`; a retry returns the existing row with `created=false`.
4. Only when `created=true` does the server emit `message:new` to `user:<recipient>` and `user:<sender>` (for 1:1) or `group:<id>` (for groups). This prevents rebroadcasting a duplicate.
5. The receiver's `addMessage()` ignores the UUID if it already has it, sorts by `seq`, and updates `lastSeq`. The bubble flips to "sent".
6. On reconnect the client resends the outbox (same UUIDs) and calls `sync(lastSeq)`, catching up anything missed while offline.

## Abdelaziz: Group Features and Performance Evaluation

### Live group events

- `server/src/sockets/index.js`
    - Manages Socket.IO group rooms and broadcasts group events.
    - Prevents group messages from being delivered twice to their sender.
- `server/src/routes/groups.js`
    - Notifies connected members when a group is created or a new member is added.

### Group-creation interface

- `client/src/screens/ListScreen.jsx`
    - Loads users and groups, and provides the form to create a group and select its members.
    - Displays loading, success, and error feedback.
- `client/src/state/store.jsx`
    - Provides the API helpers to load users, load groups, and create a group.
- `client/src/styles.css`
    - Styles the group form, member choices, and success message.

### Fan-out load test

- `loadtest/common.js`
    - Provides shared helpers for averages, percentiles, measurement summaries, rounding, and CSV output.
- `loadtest/fanout.js`
    - Sends group messages to connected test clients, measures delivery latency, and checks for missing or duplicate deliveries.
- `loadtest/results/fanout.csv`
    - Records the measured results.

| Clients | Messages | Expected deliveries | Observed deliveries | Duplicates | Mean latency | p95 latency |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 50 | 500 | 500 | 0 | 0.966 ms | 2.554 ms |

The initial run detected duplicate delivery to the sender. After correcting group-message emission, all 500 expected deliveries arrived with no duplicates.

### Message-history performance

- `loadtest/results/history.csv`
    - Records the results of running the history benchmark with and without the `idx_msg_group` index. The existing benchmark uses temporary databases with 1,000, 10,000, and 100,000 message rows.

Average query time in milliseconds:

| Database rows | Busy group, with index | Busy group, without index | Older group, with index | Older group, without index |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 0.1756 | 0.1696 | 0.1599 | 0.1937 |
| 10,000 | 0.1471 | 0.1578 | 0.1602 | 0.7116 |
| 100,000 | 0.1666 | 0.1810 | 0.1442 | 5.7212 |

At 100,000 rows, the older-group query was approximately **39.68× faster with the index**. Every query returned the requested 50 messages.

### Reproducing the performance tests

Run from the repository root:

```powershell
node loadtest\fanout.js
node loadtest\history.js
```

The tests write their CSV output under `loadtest\results\`.

## Sameh: Authentication and client architecture

- `server/src/auth/index.js` hashes passwords with bcryptjs cost 10, signs seven-day JWTs from `JWT_SECRET`, and verifies bearer tokens for REST and Socket.IO.
- `server/src/routes/auth.js` validates usernames (3–20 letters, digits, or underscores) and passwords (at least 6 characters), provides registration/login and an authenticated user list, and never returns password hashes. Duplicate usernames return 409; unknown users and wrong passwords share the same 401 response.
- `client/src/state/AuthContext.jsx` restores the saved user/token from localStorage. `client/src/api/http.js` adds bearer tokens and clears expired sessions on 401.
- `client/src/App.jsx` switches between authentication, conversation list, chat, and the server metrics dashboard. Signed-in navigation provides access to metrics.
- `client/src/api/transportManager.js` exposes the same send/receive interface for Socket.IO and REST polling. The chat transport selector lets the demo switch protocols without changing chat state or message format.
- `client/src/screens/ChatScreen.jsx` loads the latest 50 direct or group messages from `/api/history` and offers older pages. Live events continue to arrive while history is being loaded; UUID-based deduplication prevents repeated bubbles.
- Group creation updates the local list and the Socket.IO `group:created` event updates other connected members without a page reload.
- Message sync is automatic on every Socket.IO connection/reconnection; it is catch-up recovery for missed messages, not a required manual refresh.

## Sameh: Scalability test

`loadtest/scalability.js` simulates 5, 10, 25, 50, and 100 clients sending one direct message per second for 30 seconds, for both Socket.IO and REST polling, with three runs per setting. It records per-run messages sent/received, loss, errors, duplicates, mean and p95 delivery latency, and server-process CPU in `loadtest/results/scalability-full.csv`.

Measured run on the development laptop (13th Gen Intel Core i7-13620H, Linux), with the server on localhost port 3100 and an isolated in-memory SQLite database. This is a local synthetic-client result, **not** a phone/hotspot measurement; repeat on the shared hotspot before presenting it as network performance. Clients are simulated in one process, and the REST send/poll cadence is synchronized, so REST latency is sensitive to that local timing phase. Each run had zero errors, losses, or duplicates.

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

Set `BASE_URL`, `CLIENT_COUNTS`, `DURATION_SECONDS`, `REPEATS`, or `RESULTS_FILE` to select a test server, run a short smoke test, or write results elsewhere. The CPU sampler requires Linux `/proc` and `ss`; set `SERVER_PID` if it cannot identify the server process automatically.








