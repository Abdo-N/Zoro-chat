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
    },
    messagesRepo: {
      getHistory(options) {
        serviceCalls.push(options);
        return { messages: [{ seq: 3, uuid: 'history' }], hasMore: true };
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

  const duplicate = await fetch(`${baseUrl}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(duplicate.status, 200);
  assert.equal(serviceCalls[0].senderId, 1);
  assert.equal('sender_id' in serviceCalls[0].payload, false);

  const sync = await fetch(`${baseUrl}/messages?after=3&limit=500`);
  assert.deepEqual(await sync.json(), { messages: [{ seq: 4, uuid: 'synced' }] });
  assert.deepEqual(serviceCalls[2], [1, 3, 100]);

  const history = await fetch(`${baseUrl}/history?with=2&limit=10`);
  assert.deepEqual(await history.json(), {
    messages: [{ seq: 3, uuid: 'history' }],
    hasMore: true,
  });

  const groupHistory = await fetch(`${baseUrl}/history?group=8&limit=10`);
  assert.equal(groupHistory.status, 200);
  const forbiddenGroupHistory = await fetch(`${baseUrl}/history?group=9&limit=10`);
  assert.equal(forbiddenGroupHistory.status, 403);

  const invalidHistory = await fetch(`${baseUrl}/history?with=2&group=8`);
  assert.equal(invalidHistory.status, 400);
  assert.ok(metricCalls.length >= 7);
});
