import { createServer } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { attachSocketIo } from '../src/sockets/index.js';
import { db } from '../src/db/index.js';
import { signToken } from '../src/auth/index.js';

function makeToken(user) {
  return signToken({ id: user.id, username: user.username });
}

// Seed data with predictable IDs (real JWT auth: token encodes the user id).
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

const aliceToken = makeToken({ id: 1, username: 'test-user-1' });
const bobToken = makeToken({ id: 2, username: 'test-user-2' });

function connectClient(token) {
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

function sendSync(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.emit('sync:request', payload, (ack) => {
      resolve(ack);
    });
    setTimeout(() => reject(new Error('sync:request ack timed out')), 5000);
  });
}

function sendDeletionSync(socket, payload) {
  return new Promise((resolve, reject) => {
    socket.emit('sync:deletions', payload, resolve);
    setTimeout(() => reject(new Error('sync:deletions ack timed out')), 5000);
  });
}

function deleteMessage(socket, seq) {
  return new Promise((resolve, reject) => {
    socket.emit('message:delete', { seq }, resolve);
    setTimeout(() => reject(new Error('message:delete ack timed out')), 5000);
  });
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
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
  const alice = await connectClient(aliceToken);
  const bob = await connectClient(bobToken); // real JWT auth: alice is user 1, bob is user 2

  const aliceMsgs = trackMessages(alice);
  const bobMsgs = trackMessages(bob);

  await check('both clients connect', async () => {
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

  await check('direct message ack created=true', async () => {
    eq(directAck.ok, true, 'directAck.ok');
    eq(directAck.created, true, 'directAck.created');
    eq(directAck.message.body, 'hello bob', 'directAck.message.body');
    eq(directAck.message.sender_id, 1, 'directAck.message.sender_id');
    eq(directAck.message.recipient_id, 2, 'directAck.message.recipient_id');
  });

  await check('sender receives message:new echo', async () => {
    if (!directEcho) throw new Error('sender did not receive message:new');
    eq(directEcho.message.uuid, 'direct-1', 'echo uuid');
  });

  await check('second client (same user room) receives message:new', async () => {
    if (!bobEcho) throw new Error('second client did not receive message:new');
    eq(bobEcho.message.uuid, 'direct-1', 'echo uuid');
  });

  const retryAck = await sendMessage(alice, directPayload);

  await check('retry ack created=false', async () => {
    eq(retryAck.ok, true, 'retryAck.ok');
    eq(retryAck.created, false, 'retryAck.created');
  });

  const retryEcho = await waitForMessage(alice, 800);
  await check('retry does not rebroadcast message:new', async () => {
    if (retryEcho !== null) throw new Error('retry should not emit message:new again');
  });

  const emptyAck = await sendMessage(alice, null);
  await check('empty payload returns 400', async () => {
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
  await check('empty body returns 400', async () => {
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
  await check('both targets returns 400', async () => {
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
  await check('neither target returns 400', async () => {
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
  await check('nonexistent recipient returns 400', async () => {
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

  await check('group message ack created=true', async () => {
    eq(groupAck.ok, true, 'groupAck.ok');
    eq(groupAck.created, true, 'groupAck.created');
    eq(groupAck.message.group_id, group1.id, 'groupAck.message.group_id');
  });

  await check('sender receives group message:new', async () => {
    if (!groupEcho) throw new Error('sender did not receive group message:new');
    eq(groupEcho.message.uuid, 'group-1', 'group echo uuid');
  });

  // Sync / catch-up tests.
  const syncAck = await sendSync(alice, { afterSeq: 0, limit: 100 });

  await check('sync:request ack ok with messages', async () => {
    eq(syncAck.ok, true, 'syncAck.ok');
    if (!Array.isArray(syncAck.messages)) throw new Error('syncAck.messages is not an array');
    eq(syncAck.messages.length, 2, 'syncAck.messages.length (direct + group)');
    eq(syncAck.messages[0].uuid, 'direct-1', 'first synced message uuid');
    eq(syncAck.messages[1].uuid, 'group-1', 'second synced message uuid');
  });

  await check('sync:request with high afterSeq returns empty', async () => {
    const highAck = await sendSync(alice, { afterSeq: 99999, limit: 100 });
    eq(highAck.ok, true, 'highAck.ok');
    eq(highAck.messages.length, 0, 'highAck.messages empty');
  });

  await check('sync:request invalid payload returns 400', async () => {
    const badAck = await sendSync(alice, null);
    eq(badAck.ok, false, 'badAck.ok');
    eq(badAck.error.code, 400, 'badAck.error.code');
  });

  const pollAck = await sendMessage(alice, {
    uuid: 'group-poll-1',
    group_id: group1.id,
    body: 'Which day works?',
    sent_at: '2026-11-24T20:01:00.000Z',
    poll: { options: ['Friday', 'Saturday'] },
  });
  await check('socket message send creates a poll with shared options', async () => {
    eq(pollAck.ok, true, 'pollAck.ok');
    eq(pollAck.message.poll.options.length, 2, 'poll options');
    eq(pollAck.message.poll.options[0].label, 'Friday', 'first poll option');
  });

  const aliceDeletion = new Promise((resolve) => alice.once('message:deleted', resolve));
  const bobDeletion = new Promise((resolve) => bob.once('message:deleted', resolve));
  const deleteAck = await deleteMessage(alice, directAck.message.seq);
  const aliceDeletionEvent = await aliceDeletion;
  const bobDeletionEvent = await bobDeletion;

  await check('sender can delete a message and both users receive a tombstone', async () => {
    eq(deleteAck.ok, true, 'deleteAck.ok');
    eq(deleteAck.message.deleted, true, 'deleteAck.message.deleted');
    eq(deleteAck.message.body, '', 'deleteAck.message.body');
    eq(aliceDeletionEvent.message.seq, directAck.message.seq, 'sender tombstone seq');
    eq(bobDeletionEvent.message.seq, directAck.message.seq, 'recipient tombstone seq');
  });

  await check('recipient can recover missed deletions through sync', async () => {
    const deletionSync = await sendDeletionSync(bob, { afterId: 0, limit: 100 });
    eq(deletionSync.ok, true, 'deletionSync.ok');
    eq(deletionSync.messages.length, 1, 'deletionSync.messages.length');
    eq(deletionSync.messages[0].seq, directAck.message.seq, 'synced tombstone seq');
    eq(deletionSync.messages[0].deleted, true, 'synced tombstone deleted');
    eq(deletionSync.nextCursor, deleteAck.message.deletion_id, 'deletion cursor');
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
