// killtest.js: reliability test under random socket drops.
// Sends 200 numbered messages from alice to bob while randomly killing
// and reconnecting alice's socket. Asserts bob ends with exactly 200
// unique messages in order (no loss, no duplication).
//
// Run: JWT_SECRET=test-secret node loadtest/killtest.js

import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { attachSocketIo } from '../server/src/sockets/index.js';

// express/socket.io-client are server dependencies; resolve them through
// the server package so this script runs from a clean repo-root install.
const requireFromServer = createRequire(new URL('../server/package.json', import.meta.url));
const express = requireFromServer('express');
const { io } = requireFromServer('socket.io-client');
import { db } from '../server/src/db/index.js';
import { signToken } from '../server/src/auth/index.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'killtest-secret-do-not-use';

const TOTAL = 200;
const DROP_CHANCE = 0.05; // 5% chance to drop after each message

const alice = { id: 1, username: 'kill-alice' };
const bob = { id: 2, username: 'kill-bob' };
function makeToken(u) {
  return signToken({ id: u.id, username: u.username });
}

// Seed users (idempotent).
if (!db.prepare('SELECT 1 FROM users WHERE id = 1').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(1, 'kill-alice', 'hash');
}
if (!db.prepare('SELECT 1 FROM users WHERE id = 2').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(2, 'kill-bob', 'hash');
}
db.prepare('DELETE FROM messages').run();

const app = express();
app.use(express.json());
const httpServer = createServer(app);
attachSocketIo(httpServer);

httpServer.listen(0, '127.0.0.1');
await once(httpServer, 'listening');
const port = httpServer.address().port;
const url = `http://127.0.0.1:${port}`;

function connectClient(token) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { auth: { token }, transports: ['websocket', 'polling'] });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', (err) => reject(err));
  });
}

async function waitConnected(socket) {
  if (socket.connected) return;
  await new Promise((resolve) => {
    socket.once('connect', resolve);
  });
}

async function main() {
  let aSock = await connectClient(makeToken(alice));
  const bSock = await connectClient(makeToken(bob));

  const received = [];
  bSock.on('message:new', (data) => {
    received.push(data.message);
  });

  let failures = 0;

  for (let i = 1; i <= TOTAL; i++) {
    const payload = {
      uuid: `kill-${i}`,
      recipient_id: bob.id,
      group_id: null,
      body: `msg-${i}`,
      sent_at: new Date().toISOString(),
    };

    const ack = await new Promise((resolve, reject) => {
      aSock.emit('message:send', payload, (r) => resolve(r));
      setTimeout(() => reject(new Error(`ack timeout msg-${i}`)), 8000);
    });

    if (!ack.ok) {
      console.error(`msg-${i}: send failed`, ack.error);
      failures++;
      continue;
    }

    // Randomly drop alice's socket to simulate a mid-connection failure.
    if (Math.random() < DROP_CHANCE) {
      aSock.disconnect();
      await new Promise((r) => setTimeout(r, 50));
      aSock = await connectClient(makeToken(alice));
      await waitConnected(aSock);
    }

    // Small pacing so the server isn't overwhelmed.
    await new Promise((r) => setTimeout(r, 10));
  }

  // Wait for any straggling deliveries to reach bob.
  await new Promise((r) => setTimeout(r, 1500));

  const uuids = received.map((m) => m.uuid).sort();
  const expected = Array.from({ length: TOTAL }, (_, i) => `kill-${i + 1}`).sort();

  let loss = 0;
  let dup = 0;
  for (const u of expected) {
    const count = uuids.filter((x) => x === u).length;
    if (count === 0) loss++;
    else if (count > 1) dup += count - 1;
  }
  const extra = received.length - TOTAL;

  console.log(`\nSent:       ${TOTAL}`);
  console.log(`Received:   ${received.length}`);
  console.log(`Unique:     ${new Set(uuids).size}`);
  console.log(`Lost:       ${loss}`);
  console.log(`Duplicates: ${dup}`);
  console.log(`Extra msgs: ${extra}`);

  const orderOk = received
    .map((m) => Number(m.uuid.split('-')[1]))
    .every((n, i) => n === i + 1);

  console.log(`\nOrder correct: ${orderOk}`);
  console.log(`Failures (send errors): ${failures}`);

  const pass = loss === 0 && dup === 0 && orderOk && failures === 0;
  console.log(`\n${pass ? 'PASS' : 'FAIL'}: killtest (zero loss, zero duplicates, correct order)`);

  aSock.disconnect();
  bSock.disconnect();
  httpServer.close();

  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error('killtest fatal:', err);
  process.exit(1);
});
