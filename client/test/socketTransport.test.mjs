import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSocketTransport,
  LAST_DELETION_STORAGE_PREFIX,
  LAST_SEQ_STORAGE_PREFIX,
} from '../src/api/socketTransport.js';

class FakeSocket {
  constructor(syncResponses, deletionResponses = []) {
    this.handlers = new Map();
    this.onceHandlers = new Map();
    this.emitted = [];
    this.syncResponses = syncResponses;
    this.deletionResponses = deletionResponses;
    this.connected = false;
    this.disconnectCalls = 0;
    this.io = {
      handlers: new Map(),
      on: (event, callback) => this.io.handlers.set(event, callback),
      trigger: (event, ...args) => this.io.handlers.get(event)?.(...args),
    };
  }

  on(event, callback) {
    const callbacks = this.handlers.get(event) ?? [];
    callbacks.push(callback);
    this.handlers.set(event, callbacks);
    return this;
  }

  once(event, callback) {
    const callbacks = this.onceHandlers.get(event) ?? [];
    callbacks.push(callback);
    this.onceHandlers.set(event, callbacks);
    return this;
  }

  emit(event, payload, callback) {
    this.emitted.push({ event, payload });
    if (event === 'sync:request') {
      callback({ ok: true, messages: this.syncResponses.shift() ?? [] });
    } else if (event === 'sync:deletions') {
      callback(this.deletionResponses.shift() ?? {
        ok: true,
        messages: [],
        nextCursor: payload.afterId,
      });
    } else if (event === 'message:send') {
      callback({ ok: true, message: { ...payload, seq: 20 } });
    }
  }

  trigger(event, ...args) {
    for (const callback of this.handlers.get(event) ?? []) callback(...args);
    const onceCallbacks = this.onceHandlers.get(event) ?? [];
    this.onceHandlers.delete(event);
    for (const callback of onceCallbacks) callback(...args);
  }

  disconnect() {
    this.disconnectCalls += 1;
    this.connected = false;
    this.trigger('disconnect', 'io client disconnect');
  }
}

function installWindow() {
  const values = new Map();
  const originalWindow = globalThis.window;
  globalThis.window = {
    location: {
      protocol: 'http:',
      hostname: 'localhost',
    },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  };
  return {
    values,
    restore() {
      globalThis.window = originalWindow;
    },
  };
}

test('socket transport authenticates and syncs from the saved cursor on every connect', async (t) => {
  const browser = installWindow();
  t.after(browser.restore);
  const userId = 42;
  const cursorKey = `${LAST_SEQ_STORAGE_PREFIX}${userId}`;
  const deletionCursorKey = `${LAST_DELETION_STORAGE_PREFIX}${userId}`;
  browser.values.set(cursorKey, '10');
  browser.values.set(deletionCursorKey, '4');
  const encodedPayload = Buffer
    .from(JSON.stringify({ id: userId, username: 'sameh' }))
    .toString('base64url');
  const token = `header.${encodedPayload}.signature`;
  const socket = new FakeSocket([[
    { uuid: 'synced-message', seq: 11 },
  ], []], [
    {
      ok: true,
      messages: [{ uuid: 'deleted-message', seq: 8, deleted: true, deletion_id: 6 }],
      nextCursor: 6,
    },
    { ok: true, messages: [], nextCursor: 6 },
  ]);
  const transport = createSocketTransport({
    outbox: { all: () => [], remove: () => {} },
    ioFactory: (url, options) => {
      assert.equal(url, 'http://localhost:3000');
      assert.deepEqual(options.auth, { token });
      return socket;
    },
  });
  const received = [];
  const statuses = [];
  transport.onMessage(message => received.push(message));
  transport.onStatus(status => statuses.push(status));

  const connecting = transport.connect(token);
  socket.connected = true;
  socket.trigger('connect');
  await connecting;
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(socket.emitted[0], {
    event: 'sync:request',
    payload: { afterSeq: 10, limit: 100 },
  });
  assert.deepEqual(received, [
    { uuid: 'synced-message', seq: 11 },
    { uuid: 'deleted-message', seq: 8, deleted: true, deletion_id: 6 },
  ]);
  assert.equal(browser.values.get(cursorKey), '11');
  assert.equal(browser.values.get(deletionCursorKey), '6');

  const attachment = {
    mimeType: 'image/gif',
    fileName: 'wave.gif',
    data: 'R0lG',
  };
  await transport.send({
    uuid: 'gif-send',
    recipient_id: 8,
    body: '',
    sent_at: '2026-12-08T00:00:00.000Z',
    attachment,
  });
  assert.deepEqual(
    socket.emitted.find(({ event }) => event === 'message:send').payload.attachment,
    attachment,
  );
  const poll = { options: ['Friday', 'Saturday'] };
  await transport.send({
    uuid: 'poll-send',
    recipient_id: 8,
    body: 'Which day?',
    sent_at: '2026-12-08T00:00:00.000Z',
    poll,
  });
  assert.deepEqual(
    socket.emitted.filter(({ event }) => event === 'message:send').at(-1).payload.poll,
    poll,
  );
  socket.trigger('message:updated', {
    message: { uuid: 'poll-send', seq: 20, poll, pinned: { pinned_by: userId } },
  });
  assert.deepEqual(received.at(-1), {
    uuid: 'poll-send',
    seq: 20,
    poll,
    pinned: { pinned_by: userId },
  });

  socket.connected = false;
  socket.trigger('disconnect', 'transport close');
  socket.io.trigger('reconnect_attempt');
  socket.connected = true;
  socket.trigger('connect');
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(socket.emitted.filter(({ event }) => event === 'sync:request').at(-1), {
    event: 'sync:request',
    payload: { afterSeq: 20, limit: 100 },
  });
  assert.ok(statuses.includes('reconnecting'));
  transport.disconnect();
});

test('a temporary initial connection error keeps the socket available to reconnect', async (t) => {
  const browser = installWindow();
  t.after(browser.restore);
  const encodedPayload = Buffer
    .from(JSON.stringify({ id: 7, username: 'sameh' }))
    .toString('base64url');
  const token = `header.${encodedPayload}.signature`;
  const socket = new FakeSocket([[]]);
  const transport = createSocketTransport({
    outbox: { all: () => [], remove: () => {} },
    ioFactory: () => socket,
  });

  const connecting = transport.connect(token);
  socket.trigger('connect_error', new Error('temporary network failure'));
  await assert.rejects(connecting, /temporary network failure/);
  assert.equal(socket.disconnectCalls, 0);

  socket.io.trigger('reconnect_attempt');
  socket.connected = true;
  socket.trigger('connect');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(socket.disconnectCalls, 0);
  assert.ok(socket.emitted.some(({ event }) => event === 'sync:request'));
  transport.disconnect();
});

test('socket transport forwards group-created events to subscribers', async (t) => {
  const browser = installWindow();
  t.after(browser.restore);
  const encodedPayload = Buffer
    .from(JSON.stringify({ id: 9, username: 'sameh' }))
    .toString('base64url');
  const token = `header.${encodedPayload}.signature`;
  const socket = new FakeSocket([[]]);
  const transport = createSocketTransport({
    outbox: { all: () => [], remove: () => {} },
    ioFactory: () => socket,
  });
  const received = [];
  const unsubscribe = transport.onGroupCreated((group) => received.push(group));

  const connecting = transport.connect(token);
  socket.connected = true;
  socket.trigger('connect');
  await connecting;
  socket.trigger('group:created', { group: { id: 17, name: 'Project team' } });
  unsubscribe();
  socket.trigger('group:created', { group: { id: 18, name: 'Other team' } });

  assert.deepEqual(received, [{ id: 17, name: 'Project team' }]);
  transport.disconnect();
});
