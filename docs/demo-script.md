# Demo script (5 minutes, rehearse to finish in 4)

Grading demo for the CSEN 503 messaging project. Timeliness is graded:
start everything 30 minutes early, test the hotspot, and keep this script
open on the laptop.

## Before the slot (30 minutes early)

- [ ] Laptop plugged in/charged; all four phones charged, auto-lock set to
      10 minutes (a locked phone drops its connection).
- [ ] Hotspot on; laptop + all four phones joined to it (check client
      isolation: every phone must load the app URL).
- [ ] Start the demo stack from the repo root:

  ```bash
  npm run demo
  ```

  This builds the client, starts the server on port 3000, then prints the
  LAN URL and a QR code. Every phone opens `http://<laptop-ip>:3000` (or
  scans the QR code). If the QR code does not scan, type the URL manually.
- [ ] Each member registers/logs in on their own phone (unique username,
      e.g. the team member's name). Pre-login all four phones.
- [ ] Open the metrics dashboard on the laptop (sign in, then Metrics) and
      confirm the connection count reaches 4.
- [ ] Backup plan: a second hotspot/phone data connection ready if the first
      hotspot fails; re-run `npm run demo` and use the new URL/IP if the
      laptop's hotspot IP changed.

## Timed script

| Time | Action | Presenter |
| ---: | --- | --- |
| 0:00 | Server already running via `npm run demo`. Show the metrics screen on the laptop: 4 phones connected, live counters. | Abdelaziz |
| 0:30 | Phone A and Phone B chat both ways in real time (several quick messages). | Abdo |
| 1:15 | Optional quick check: switch one phone to REST mode (protocol selector in chat) and exchange a message with A; point at the protocol split on the metrics screen. | Belal |
| 1:45 | Group chat with all four phones; send a message and show sender names. | Abdelaziz |
| 2:30 | Turn Phone C's Wi-Fi/airplane mode on, send it two messages from A, turn connectivity back on — messages appear on C **without refreshing**. | Abdo |
| 3:15 | Log in as the same user on a second device (laptop browser or spare phone); full history is shown. | Sameh |
| 3:45 | Close one phone's browser/tab: the metrics connection count drops by one and the remaining phones keep chatting. Mention the results tables in the PDF/README (latency, scalability, fan-out, history index). | Sameh |
| 4:15 | Buffer for TA questions/fallbacks. Finish by 5:00 at the latest. | All |

## Talking points if the TA asks

- **Two protocols:** Socket.IO push vs. REST polling, same messageService,
  same message format — difference is discovery (push vs. next poll).
- **No loss / no duplication:** client UUID + UNIQUE constraint, outbox
  resend on reconnect, broadcast only for newly created messages.
- **Instant sync:** `lastSeq` catch-up on reconnect, plus a separate
  deletion cursor; works without manual refresh.
- **Metrics:** live connections, messages/sec by protocol, REST req/sec and
  bytes; closing a phone drops the count within seconds.

## Fallbacks

- **Phone cannot load the URL:** check both devices are on the same
  hotspot, the IP still matches the `npm run demo` output (re-run it if the
  IP changed), ports 3000/5173 are allowed through the laptop firewall, and
  the hotspot is not isolating clients. See `docs/network-setup.md`.
- **A feature fails live:** move on (the rubric scores each item
  independently) and use the matching loadtest/README result as evidence,
  e.g. `node loadtest/killtest.js` for loss/duplication.
- **Server crash:** restart with `npm run demo`; registered accounts and
  message history persist in the SQLite file.
