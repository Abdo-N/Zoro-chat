// latency.js: socket.io vs REST polling latency test.
// Sends 200 numbered messages 100ms apart, measures arrival - send time.
// Runs socket.io once, then REST polling at 250 / 1000 / 2000 ms.
// Output: mean, p50, p95, max per protocol and interval.
//
// Run: JWT_SECRET=test-secret node loadtest/latency.js

import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { attachSocketIo } from '../server/src/sockets/index.js';
import { createAuthRouter } from '../server/src/routes/auth.js';
import { createMessagesRouter } from '../server/src/routes/messages.js';
import { db } from '../server/src/db/index.js';
import { signToken } from '../server/src/auth/index.js';
import { requireAuth } from '../server/src/auth/index.js';
import {
  deleteMessageForUser,
  sendMessage as svcSend,
  syncDeletionsForUser,
  syncForUser,
} from '../server/src/services/messageService.js';
import {
  socketConnected as mSocketConnected,
  socketDisconnected as mSocketDisconnected,
  messageStored as mMessageStored,
  restRequest as mRestRequest,
  snapshot as mSnapshot,
} from '../server/src/metrics/metrics.js';

const metrics = {
  socketConnected: mSocketConnected,
  socketDisconnected: mSocketDisconnected,
  messageStored: mMessageStored,
  restRequest: mRestRequest,
  snapshot: mSnapshot,
};
import {
  createUser as uCreateUser,
  findByUsername as uFindByUsername,
  findById as uFindById,
  listAll as uListAll,
} from '../server/src/db/usersRepo.js';
import {
  createGroup as gCreateGroup,
  addMember as gAddMember,
  isMember as gIsMember,
  listForUser as gListForUser,
  findById as gFindById,
} from '../server/src/db/groupsRepo.js';
import {
  insertIfNew as mInsertIfNew,
  getAfterForUser as mGetAfterForUser,
  getHistory as mGetHistory,
} from '../server/src/db/messagesRepo.js';

const usersRepo = { createUser: uCreateUser, findByUsername: uFindByUsername, findById: uFindById, listAll: uListAll };
const groupsRepo = { createGroup: gCreateGroup, addMember: gAddMember, isMember: gIsMember, listForUser: gListForUser, findById: gFindById };
const messagesRepo = { insertIfNew: mInsertIfNew, getAfterForUser: mGetAfterForUser, getHistory: mGetHistory };
import { summarize, round, toCsv } from './common.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'latency-secret-do-not-use';

const TOTAL = 200;
const PACE_MS = 100;
const POLL_INTERVALS = [250, 1000, 2000];

const alice = { id: 1, username: 'lat-alice' };
const bob = { id: 2, username: 'lat-bob' };
function makeToken(u) {
  return signToken({ id: u.id, username: u.username });
}

// Seed users (idempotent).
if (!db.prepare('SELECT 1 FROM users WHERE id = 1').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(1, 'lat-alice', 'hash');
}
if (!db.prepare('SELECT 1 FROM users WHERE id = 2').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(2, 'lat-bob', 'hash');
}
db.prepare('DELETE FROM messages').run();

// Build an express app with auth + messages REST routes (local to this test).
const app = express();
app.use(express.json());
app.use('/api', createAuthRouter({ usersRepo }));
app.use('/api', createMessagesRouter({
  requireAuth,
  messageService: {
    sendMessage: svcSend,
    syncForUser,
    deleteMessageForUser,
    syncDeletionsForUser,
  },
  messagesRepo,
  usersRepo,
  groupsRepo,
  metrics,
  messageEvents: { notifyMessageDeleted() {} },
}));

const httpServer = createServer(app);
attachSocketIo(httpServer);

httpServer.listen(0, '127.0.0.1');
await once(httpServer, 'listening');
const port = httpServer.address().port;
const url = `http://127.0.0.1:${port}`;

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const socket = io(url, { auth: { token }, transports: ['websocket', 'polling'] });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', (err) => reject(err));
  });
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runSocketIo() {
  const aSock = await connectSocket(makeToken(alice));
  const bSock = await connectSocket(makeToken(bob));

  const received = [];
  bSock.on('message:new', (data) => {
    received.push({ uuid: data.message.uuid, arrival: Date.now() });
  });

  const latencies = [];
  for (let i = 1; i <= TOTAL; i++) {
    const sendTime = Date.now();
    const payload = {
      uuid: `lat-socket-${i}`,
      recipient_id: bob.id,
      group_id: null,
      body: `latency-${i}`,
      sent_at: new Date().toISOString(),
    };
    await new Promise((resolve, reject) => {
      aSock.emit('message:send', payload, (ack) => {
        if (!ack || !ack.ok) reject(new Error(ack?.error?.message || 'send failed'));
        else resolve();
      });
      setTimeout(() => reject(new Error(`ack timeout socket-${i}`)), 5000);
    });
    // Wait for the message:new to arrive (it's pushed live, so fast).
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 500);
      const check = () => {
        if (received.some((m) => m.uuid === payload.uuid)) {
          clearTimeout(t);
          resolve();
        } else if (Date.now() - sendTime < 1000) {
          setTimeout(check, 10);
        } else {
          clearTimeout(t);
          resolve();
        }
      };
      check();
    });
    const arrival = received.find((m) => m.uuid === payload.uuid);
    if (arrival) {
      latencies.push(arrival.arrival - sendTime);
    }
    await sleep(PACE_MS);
  }

  aSock.disconnect();
  bSock.disconnect();
  return latencies;
}

async function runRest(pollInterval) {
  // REST: alice POSTs messages, bob polls GET /api/messages?after=N.
  const aliceToken = makeToken(alice);
  const bobToken = makeToken(bob);

  const headers = (token) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  });

  const latencies = [];
  let lastSeq = 0;

  for (let i = 1; i <= TOTAL; i++) {
    const sendTime = Date.now();
    const payload = {
      uuid: `lat-rest-${i}`,
      recipient_id: bob.id,
      group_id: null,
      body: `latency-${i}`,
      sent_at: new Date().toISOString(),
    };

    const postRes = await fetch(`${url}/api/messages`, {
      method: 'POST',
      headers: headers(aliceToken),
      body: JSON.stringify(payload),
    });
    if (!postRes.ok) {
      throw new Error(`REST post ${i} failed: ${postRes.status}`);
    }

    // Bob polls until he sees this message or timeout. Pages through all
    // messages by advancing lastSeq to the max seq seen so far.
    const deadline = Date.now() + 5000;
    let found = false;
    let pollCount = 0;
    while (Date.now() < deadline) {
      const pollRes = await fetch(`${url}/api/messages?after=${lastSeq}`, {
        headers: headers(bobToken),
      });
      const payloadJson = await pollRes.json();
      const msgs = payloadJson.messages || [];
      const foundMsg = msgs.find((m) => m.uuid === payload.uuid);
      if (foundMsg) {
        latencies.push(Date.now() - sendTime);
        found = true;
        break;
      }
      if (msgs.length > 0) {
        lastSeq = Math.max(lastSeq, ...msgs.map((m) => m.seq));
      }
      pollCount++;
      await sleep(pollInterval);
    }
    if (!found) {
      throw new Error(`REST msg-${i} not received within timeout (polled ${pollCount} times, lastSeq=${lastSeq})`);
    }
  }

  return latencies;
}

async function main() {
  const rows = [];

  console.log('Running socket.io latency...');
  const socketLat = await runSocketIo();
  const socketSumm = summarize(socketLat);
  rows.push({ protocol: 'socket.io', interval: 'n/a (push)', ...socketSumm });
  console.log(`  mean=${round(socketSumm.mean)}ms p50=${round(socketSumm.p50)}ms p95=${round(socketSumm.p95)}ms max=${round(socketSumm.max)}ms n=${socketSumm.n}`);

  // Clear messages so REST starts from a clean seq space.
  db.prepare('DELETE FROM messages').run();

  for (const interval of POLL_INTERVALS) {
    db.prepare('DELETE FROM messages').run();
    console.log(`\nRunning REST polling @ ${interval}ms...`);
    const restLat = await runRest(interval);
    const restSumm = summarize(restLat);
    rows.push({ protocol: 'REST', interval: `${interval}ms`, ...restSumm });
    console.log(`  mean=${round(restSumm.mean)}ms p50=${round(restSumm.p50)}ms p95=${round(restSumm.p95)}ms max=${round(restSumm.max)}ms n=${restSumm.n}`);
  }

  console.log('\n--- Latency results (ms) ---');
  console.log(toCsv(rows));

  httpServer.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('latency fatal:', err);
  process.exit(1);
});
