import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/api/restTransport.js', import.meta.url), 'utf8');
const transportModule = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);
const { createRestTransport } = transportModule;

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
  };
}

test('connect resends queued messages with their UUIDs and syncs from lastSeq', async () => {
  const queued = [{
    uuid: 'queued-uuid',
    recipient_id: 2,
    group_id: null,
    body: 'retry me',
    sent_at: '2026-11-24T20:00:00.000Z',
  }];
  const requests = [];
  const incoming = [];
  const transport = createRestTransport({
    outbox: {
      async all() {
        return [...queued];
      },
      async remove(uuid) {
        const index = queued.findIndex((message) => message.uuid === uuid);
        if (index >= 0) queued.splice(index, 1);
      },
    },
    getLastSeq: () => 23,
    pollIntervalMs: 60_000,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (options.method === 'POST') {
        return jsonResponse({ message: { uuid: 'queued-uuid', seq: 24 } }, 201);
      }
      return jsonResponse({ messages: [{ uuid: 'incoming', seq: 25 }] });
    },
  });
  transport.onMessage((message) => incoming.push(message));

  await transport.connect('jwt-token');

  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer jwt-token');
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    uuid: 'queued-uuid',
    recipient_id: 2,
    group_id: null,
    body: 'retry me',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  assert.equal(requests[0].url, '/api/messages');
  assert.equal(requests[1].url, '/api/messages?after=23');
  assert.deepEqual(incoming, [
    { uuid: 'queued-uuid', seq: 24 },
    { uuid: 'incoming', seq: 25 },
  ]);
  assert.deepEqual(queued, []);

  transport.disconnect();
});

test('REST polling persists a deletion cursor and merges remote tombstones', async (t) => {
  const originalWindow = globalThis.window;
  const storage = new Map([['messaging-app-last-deletion:42', '3']]);
  globalThis.window = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  };
  t.after(() => {
    globalThis.window = originalWindow;
  });

  const requested = [];
  const received = [];
  const transport = createRestTransport({
    outbox: { all: async () => [], remove: async () => {} },
    getUserId: () => 42,
    pollIntervalMs: 60_000,
    fetchImpl: async (url) => {
      requested.push(url);
      if (url.startsWith('/api/messages/deletions')) {
        return jsonResponse({
          messages: [{ uuid: 'gone', seq: 4, body: '', deleted: true }],
          nextCursor: 4,
        });
      }
      return jsonResponse({ messages: [{ uuid: 'new', seq: 5 }] });
    },
  });
  t.after(() => transport.disconnect());
  transport.onMessage((message) => received.push(message));
  await transport.connect('jwt-token');

  assert.deepEqual(requested, [
    '/api/messages?after=0',
    '/api/messages/deletions?after=3',
  ]);
  assert.deepEqual(received.map(({ uuid }) => uuid), ['new', 'gone']);
  assert.equal(storage.get('messaging-app-last-deletion:42'), '4');
});

test('send returns the stored message, and failed requests reject and report errors', async (t) => {
  const failures = [];
  let postedPayload;
  const transport = createRestTransport({
    outbox: { all: async () => [], remove: async () => {} },
    fetchImpl: async (_url, options) => {
      if (options.method === 'POST') {
        const body = JSON.parse(options.body);
        postedPayload = body;
        if (
          body.uuid === 'send-uuid'
          || body.uuid === 'attachment-uuid'
          || body.uuid === 'poll-uuid'
        ) {
          return jsonResponse({ message: { uuid: body.uuid, seq: 8 } }, 200);
        }
        return jsonResponse({ error: 'unavailable' }, 503);
      }
      return jsonResponse({ messages: [] });
    },
  });
  t.after(() => transport.disconnect());
  transport.onError((error) => failures.push(error));
  await transport.connect('jwt-token');

  const ack = await transport.send({ uuid: 'send-uuid', body: 'hello' });
  assert.deepEqual(ack, { uuid: 'send-uuid', seq: 8 });
  const attachment = {
    mimeType: 'image/gif',
    fileName: 'wave.gif',
    data: 'R0lG',
  };
  await transport.send({
    uuid: 'attachment-uuid',
    body: '',
    attachment,
  });
  assert.deepEqual(postedPayload.attachment, attachment);
  const poll = { options: ['Friday', 'Saturday'] };
  await transport.send({
    uuid: 'poll-uuid',
    body: 'Which day?',
    poll,
  });
  assert.deepEqual(postedPayload.poll, poll);
  await assert.rejects(transport.send({ uuid: 'failed-uuid', body: 'hello' }), /unavailable/);
  assert.equal(failures.length, 1);
});

test('disconnect prevents an in-flight outbox acknowledgement reaching listeners', async () => {
  const queued = [{
    uuid: 'disconnect-uuid',
    recipient_id: 2,
    body: 'queued',
    sent_at: '2026-11-24T20:00:00.000Z',
  }];
  let releaseResponse;
  let announceRequest;
  const requestStarted = new Promise((resolve) => {
    announceRequest = resolve;
  });
  const transport = createRestTransport({
    outbox: {
      async all() {
        return queued;
      },
      async remove(uuid) {
        const index = queued.findIndex((message) => message.uuid === uuid);
        if (index >= 0) queued.splice(index, 1);
      },
    },
    pollIntervalMs: 60_000,
    fetchImpl: () => {
      announceRequest();
      return new Promise((resolve) => {
        releaseResponse = resolve;
      });
    },
  });
  const incoming = [];
  transport.onMessage((message) => incoming.push(message));
  const connecting = transport.connect('jwt-token');
  await requestStarted;
  transport.disconnect();
  releaseResponse(jsonResponse({ message: { uuid: 'disconnect-uuid', seq: 10 } }, 201));
  await connecting;

  assert.deepEqual(incoming, []);
  assert.deepEqual(queued, []);
});

test('unauthorized sync reports the error and stops the polling connection', async (t) => {
  const errors = [];
  const statuses = [];
  const transport = createRestTransport({
    outbox: { all: async () => [], remove: async () => {} },
    pollIntervalMs: 60_000,
    fetchImpl: async () => jsonResponse({ error: 'unauthorized' }, 401),
  });
  t.after(() => transport.disconnect());
  transport.onError((error) => errors.push(error));
  transport.onStatus((status) => statuses.push(status));

  await transport.connect('expired-token');

  assert.equal(errors.length, 1);
  assert.equal(statuses.at(-1), 'offline');
  await assert.rejects(transport.sync(0), /not connected/);
});
