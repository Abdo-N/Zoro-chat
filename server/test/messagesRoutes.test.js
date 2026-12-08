import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMessagesRouter } from '../src/routes/messages.js';

test('REST messaging endpoints preserve the message contract and status codes', async (t) => {
  const sent = new Map();
  const serviceCalls = [];
  const metricCalls = [];
  const router = createMessagesRouter({
    requireAuth(req, _res, next) {
      req.user = { id: 1, username: 'alice' };
      next();
    },
    messageService: {
      async sendMessage(senderId, payload) {
        serviceCalls.push({ senderId, payload });
        const existing = sent.get(payload.uuid);
        if (existing) return { message: existing, created: false };
        const message = { ...payload, sender_id: senderId, sender_name: 'alice', seq: sent.size + 1 };
        sent.set(payload.uuid, message);
        return { message, created: true };
      },
      async syncForUser(...args) {
        serviceCalls.push(args);
        return [{ seq: 4, uuid: 'synced' }];
      },
      async deleteMessageForUser(userId, seq) {
        serviceCalls.push({ delete: true, userId, seq });
        return { seq, uuid: 'deleted', sender_id: userId, recipient_id: 2, deleted: true };
      },
      async syncDeletionsForUser(userId, afterId, limit) {
        serviceCalls.push({ syncDeletions: true, userId, afterId, limit });
        return { messages: [{ uuid: 'deleted', seq: 9, deleted: true }], nextCursor: 3 };
      },
      async voteOnPoll(userId, seq, optionIndex) {
        serviceCalls.push({ votePoll: true, userId, seq, optionIndex });
        return { seq, uuid: 'poll', sender_id: 1, poll: { myVote: optionIndex } };
      },
      async closePoll(userId, seq) {
        serviceCalls.push({ closePoll: true, userId, seq });
        return { seq, uuid: 'poll', sender_id: 1, poll: { closed: true } };
      },
      async setMessagePinned(userId, seq, pinned) {
        serviceCalls.push({ setPinned: true, userId, seq, pinned });
        return { seq, uuid: 'pinned', sender_id: 1, pinned: pinned ? { pinned_by: userId } : undefined };
      },
      async listPinnedMessages(userId, conversation) {
        serviceCalls.push({ listPins: true, userId, conversation });
        return [{ seq: 9, uuid: 'pinned' }];
      },
      async searchMessages(userId, query, conversation) {
        serviceCalls.push({ search: true, userId, query, conversation });
        return [{ seq: 4, uuid: 'search-result', body: 'hello there' }];
      },
      async setMessageReaction(userId, seq, emoji, active) {
        serviceCalls.push({ reaction: true, userId, seq, emoji, active });
        return { seq, uuid: 'reaction', reactions: [{ emoji, count: 1, reacted: active }] };
      },
      async markConversationRead(userId, conversation, seq) {
        serviceCalls.push({ markRead: true, userId, conversation, seq });
        return { lastReadSeq: seq };
      },
      async listReadReceipts(userId, conversation) {
        serviceCalls.push({ readReceipts: true, userId, conversation });
        return [{ userId: 2, lastReadSeq: 4 }];
      },
    },
    messagesRepo: {
      getHistory(options) {
        serviceCalls.push(options);
        return { messages: [{ seq: 3, uuid: 'history' }], hasMore: true };
      },
      getPinnedForConversation() {
        return [];
      },
    },
    usersRepo: {
      findById(id) {
        return id === 2 ? { id, username: 'bob' } : null;
      },
    },
    groupsRepo: {
      isMember(groupId, userId) {
        return groupId === 8 && userId === 1;
      },
    },
    metrics: {
      restRequest(...args) {
        metricCalls.push(args);
      },
      messageStored(protocol) {
        metricCalls.push(['messageStored', protocol]);
      },
    },
    messageEvents: {
      notifyMessageCreated(message) {
        serviceCalls.push({ broadcastCreated: message.seq });
      },
      notifyMessageDeleted(message) {
        serviceCalls.push({ broadcastDelete: message.seq });
      },
      notifyMessageUpdated(message) {
        serviceCalls.push({ broadcastUpdate: message.seq });
      },
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api', router);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.message });
  });

  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/api`;

  const payload = {
    uuid: 'rest-uuid',
    sender_id: 999,
    recipient_id: 2,
    group_id: null,
    body: 'hello',
    sent_at: '2026-11-24T20:00:00.000Z',
  };
  const created = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).message.sender_id, 1);
  assert.equal(metricCalls.filter((call) => call[0] === 'messageStored').length, 1);
  assert.deepEqual(serviceCalls[1], { broadcastCreated: 1 });

  const duplicate = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(duplicate.status, 200);
  assert.equal(metricCalls.filter((call) => call[0] === 'messageStored').length, 1);
  assert.equal(serviceCalls.filter((call) => call.broadcastCreated === 1).length, 1);
  assert.equal(serviceCalls[0].senderId, 1);
  assert.equal('sender_id' in serviceCalls[0].payload, false);

  const sync = await fetch(`${baseUrl}/messages?after=3&limit=500`);
  assert.deepEqual(await sync.json(), { messages: [{ seq: 4, uuid: 'synced' }] });
  assert.deepEqual(serviceCalls.find(Array.isArray), [1, 3, 100]);

  const history = await fetch(`${baseUrl}/history?with=2&limit=10`);
  assert.deepEqual(await history.json(), {
    messages: [{ seq: 3, uuid: 'history' }],
    hasMore: true,
  });

  const groupHistory = await fetch(`${baseUrl}/history?group=8&limit=10`);
  assert.equal(groupHistory.status, 200);
  const forbiddenGroupHistory = await fetch(`${baseUrl}/history?group=9&limit=10`);
  assert.equal(forbiddenGroupHistory.status, 403);

  const deleted = await fetch(`${baseUrl}/messages/9`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), {
    message: { seq: 9, uuid: 'deleted', sender_id: 1, recipient_id: 2, deleted: true },
  });
  assert.deepEqual(serviceCalls.at(-2), { delete: true, userId: 1, seq: 9 });
  assert.deepEqual(serviceCalls.at(-1), { broadcastDelete: 9 });

  const deletions = await fetch(`${baseUrl}/messages/deletions?after=2`);
  assert.deepEqual(await deletions.json(), {
    messages: [{ uuid: 'deleted', seq: 9, deleted: true }],
    nextCursor: 3,
  });
  assert.deepEqual(serviceCalls.at(-1), {
    syncDeletions: true,
    userId: 1,
    afterId: 2,
    limit: 100,
  });

  const invalidDelete = await fetch(`${baseUrl}/messages/not-a-sequence`, { method: 'DELETE' });
  assert.equal(invalidDelete.status, 400);

  const invalidHistory = await fetch(`${baseUrl}/history?with=2&group=8`);
  assert.equal(invalidHistory.status, 400);

  const vote = await fetch(`${baseUrl}/messages/9/polls/votes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ option_index: 1 }),
  });
  assert.equal(vote.status, 200);
  assert.deepEqual(serviceCalls.slice(-2), [
    { votePoll: true, userId: 1, seq: 9, optionIndex: 1 },
    { broadcastUpdate: 9 },
  ]);

  const closePoll = await fetch(`${baseUrl}/messages/9/polls/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(closePoll.status, 200);
  const pin = await fetch(`${baseUrl}/messages/9/pin`, { method: 'POST' });
  assert.equal(pin.status, 200);
  const unpin = await fetch(`${baseUrl}/messages/9/pin`, { method: 'DELETE' });
  assert.equal(unpin.status, 200);
  const pins = await fetch(`${baseUrl}/pins?with=2`);
  assert.deepEqual(await pins.json(), { messages: [{ seq: 9, uuid: 'pinned' }] });
  assert.equal(serviceCalls.at(-1).conversation.withUser, 2);

  const search = await fetch(`${baseUrl}/messages/search?q=hello&with=2`);
  assert.deepEqual(await search.json(), {
    messages: [{ seq: 4, uuid: 'search-result', body: 'hello there' }],
  });
  assert.deepEqual(serviceCalls.at(-1), {
    search: true,
    userId: 1,
    query: 'hello',
    conversation: { withUser: 2 },
  });

  const reaction = await fetch(`${baseUrl}/messages/4/reactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ emoji: '❤️', active: true }),
  });
  assert.equal(reaction.status, 200);
  assert.deepEqual(serviceCalls.slice(-2), [
    { reaction: true, userId: 1, seq: 4, emoji: '❤️', active: true },
    { broadcastUpdate: 4 },
  ]);

  const readCursor = await fetch(`${baseUrl}/messages/read`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ with: 2, seq: 4 }),
  });
  assert.deepEqual(await readCursor.json(), { lastReadSeq: 4 });
  const invalidReadCursor = await fetch(`${baseUrl}/messages/read`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ with: 'not-an-id', seq: 4 }),
  });
  assert.equal(invalidReadCursor.status, 400);
  assert.match(invalidReadCursor.headers.get('content-type'), /application\/json/);
  assert.match((await invalidReadCursor.json()).error, /with must be an integer/);
  const receipts = await fetch(`${baseUrl}/messages/read-receipts?with=2`);
  assert.deepEqual(await receipts.json(), {
    receipts: [{ userId: 2, lastReadSeq: 4 }],
  });

  const invalidVote = await fetch(`${baseUrl}/messages/9/polls/votes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ option_index: -1 }),
  });
  assert.equal(invalidVote.status, 400);
  assert.ok(metricCalls.length >= 7);
});
