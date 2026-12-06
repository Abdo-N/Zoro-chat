import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { attachSocketIo } from '../src/sockets/index.js';
import { db } from '../src/db/index.js';

// Seed data with predictable IDs (stub auth assigns every socket to user 1).
if (!db.prepare('SELECT 1 FROM users WHERE id = 1').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(1, 'test-user-1', 'hash');
}
if (!db.prepare('SELECT 1 FROM users WHERE id = 2').get()) {
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(2, 'test-user-2', 'hash');
}

const existingGroup = db.prepare('SELECT * FROM groups WHERE created_by = 1 LIMIT 1').get();
let group1;
if (existingGroup) {
  group1 = existingGroup;
  db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(existingGroup.id, 1);
  db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(existingGroup.id, 2);
} else {
  const result = db.prepare('INSERT INTO groups (name, created_by) VALUES (?, ?)').run('test-group', 1);
  group1 = { id: Number(result.lastInsertRowid), name: 'test-group', created_by: 1 };
  db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(group1.id, 1);
  db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)').run(group1.id, 2);
}

// Clear messages from previous runs so uuid dedupe starts clean.
db.prepare('DELETE FROM messages').run();

const app = express();
app.use(express.json());
const httpServer = createServer(app);
attachSocketIo(httpServer);

httpServer.listen(0, '127.0.0.1');
await once(httpServer, 'listening');
const port = httpServer.address().port;
const url = `http://127.0.0.1:${port}`;

function connectClient(token = 'any-token') {
  return new Promise((resolve, reject) => {
    const socket = io(url, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', (err) => reject(err));
  });
}

function trackMessages(socket) {
  const received = [];
  socket.on('message:new', (data) => received.push(data));
  return received;
}

function waitForMessage(socket, ms = 2000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    socket.once('message:new', (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function sendMessage(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.emit('message:send', payload, (ack) => {
      resolve(ack);
    });
    setTimeout(() => reject(new Error('message:send ack timed out')), 5000);
  });
}

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: error.message });
    console.log(`FAIL: ${name} — ${error.message}`);
  }
}

function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

try {
  const alice = await connectClient('token-alice');
  const bob = await connectClient('token-bob'); // stub auth: both are user 1

  const aliceMsgs = trackMessages(alice);
  const bobMsgs = trackMessages(bob);

  check('both clients connect', () => {
    if (!alice.connected) throw new Error('alice not connected');
    if (!bob.connected) throw new Error('bob not connected');
  });

  const directPayload = {
    uuid: 'direct-1',
    recipient_id: 2,
    group_id: null,
    body: 'hello bob',
    sent_at: '2026-11-24T20:00:00.000Z',
  };
  // Set up message:new listeners before sending, since the server emits
  // message:new before replying with the ack.
  const directEchoPromise = waitForMessage(alice);
  const bobEchoPromise = waitForMessage(bob);
  const directAck = await sendMessage(alice, directPayload);
  const directEcho = await directEchoPromise;
  const bobEcho = await bobEchoPromise;

  check('direct message ack created=true', () => {
    eq(directAck.ok, true, 'directAck.ok');
    eq(directAck.created, true, 'directAck.created');
    eq(directAck.message.body, 'hello bob', 'directAck.message.body');
    eq(directAck.message.sender_id, 1, 'directAck.message.sender_id');
    eq(directAck.message.recipient_id, 2, 'directAck.message.recipient_id');
  });

  check('sender receives message:new echo', () => {
    if (!directEcho) throw new Error('sender did not receive message:new');
    eq(directEcho.message.uuid, 'direct-1', 'echo uuid');
  });

  check('second client (same user room) receives message:new', () => {
    if (!bobEcho) throw new Error('second client did not receive message:new');
    eq(bobEcho.message.uuid, 'direct-1', 'echo uuid');
  });

  const retryAck = await sendMessage(alice, directPayload);

  check('retry ack created=false', () => {
    eq(retryAck.ok, true, 'retryAck.ok');
    eq(retryAck.created, false, 'retryAck.created');
  });

  const retryEcho = await waitForMessage(alice, 800);
  check('retry does not rebroadcast message:new', () => {
    if (retryEcho !== null) throw new Error('retry should not emit message:new again');
  });

  const emptyAck = await sendMessage(alice, null);
  check('empty payload returns 400', () => {
    eq(emptyAck.ok, false, 'emptyAck.ok');
    eq(emptyAck.error.code, 400, 'emptyAck.error.code');
  });

  const noBodyAck = await sendMessage(alice, {
    uuid: 'nb-1',
    recipient_id: 2,
    group_id: null,
    body: '',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  check('empty body returns 400', () => {
    eq(noBodyAck.ok, false, 'noBodyAck.ok');
    eq(noBodyAck.error.code, 400, 'noBodyAck.error.code');
  });

  const bothAck = await sendMessage(alice, {
    uuid: 'both-1',
    recipient_id: 2,
    group_id: 1,
    body: 'x',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  check('both targets returns 400', () => {
    eq(bothAck.ok, false, 'bothAck.ok');
    eq(bothAck.error.code, 400, 'bothAck.error.code');
  });

  const neitherAck = await sendMessage(alice, {
    uuid: 'neither-1',
    recipient_id: null,
    group_id: null,
    body: 'x',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  check('neither target returns 400', () => {
    eq(neitherAck.ok, false, 'neitherAck.ok');
    eq(neitherAck.error.code, 400, 'neitherAck.error.code');
  });

  const badRecipientAck = await sendMessage(alice, {
    uuid: 'bad-recip-1',
    recipient_id: 9999,
    group_id: null,
    body: 'x',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  check('nonexistent recipient returns 400', () => {
    eq(badRecipientAck.ok, false, 'badRecipientAck.ok');
    eq(badRecipientAck.error.code, 400, 'badRecipientAck.error.code');
  });

  const groupPayload = {
    uuid: 'group-1',
    recipient_id: null,
    group_id: group1.id,
    body: 'hi group',
    sent_at: '2026-11-24T20:00:00.000Z',
  };
  const groupEchoPromise = waitForMessage(alice);
  const groupAck = await sendMessage(alice, groupPayload);
  const groupEcho = await groupEchoPromise;

  check('group message ack created=true', () => {
    eq(groupAck.ok, true, 'groupAck.ok');
    eq(groupAck.created, true, 'groupAck.created');
    eq(groupAck.message.group_id, group1.id, 'groupAck.message.group_id');
  });

  check('sender receives group message:new', () => {
    if (!groupEcho) throw new Error('sender did not receive group message:new');
    eq(groupEcho.message.uuid, 'group-1', 'group echo uuid');
  });

  alice.disconnect();
  bob.disconnect();

  const failures = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
  if (failures.length > 0) process.exit(1);
} finally {
  httpServer.close();
}
process.exit(0);
