import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocketTransport } from '../src/api/socketTransport.js';

// Minimal mock socket.io-client: returns a mock socket with emit/on/once/disconnect.
function createMockIo() {
  const sockets = new Map();
  const io = (url, opts) => {
    const socket = {
      id: 'mock-socket-id',
      connected: true,
      auth: opts?.auth,
      disconnect() { this.connected = false; },
      emit(event, payload, ack) {
        if (event === 'message:send') {
          setTimeout(() => {
            ack && ack({ ok: true, message: { ...payload, seq: 100, created: true } });
          }, 0);
        } else if (event === 'sync:request') {
          const { afterSeq } = payload;
          const messages = [];
          if (afterSeq < 3) {
            messages.push({ uuid: `synced-${afterSeq + 1}`, seq: afterSeq + 1 });
          }
          ack && ack({ ok: true, messages });
        }
      },
      on(event, listener) {
        if (!socket._listeners) socket._listeners = {};
        if (!socket._listeners[event]) socket._listeners[event] = [];
        socket._listeners[event].push(listener);
        // Emit connect immediately so pending promises resolve.
        if (event === 'connect') {
          setTimeout(() => listener(), 0);
        }
      },
      once(event, listener) {
        if (!socket._onceListeners) socket._onceListeners = {};
        if (!socket._onceListeners[event]) socket._onceListeners[event] = [];
        socket._onceListeners[event].push(listener);
        if (event === 'connect') {
          setTimeout(() => listener(), 0);
        }
      },
      _emit(event, data) {
        const listeners = [...(socket._listeners?.[event] || [])];
        for (const fn of listeners) fn(data);
      },
      _emitOnce(event, data) {
        const listeners = [...(socket._onceListeners?.[event] || [])];
        socket._onceListeners[event] = [];
        for (const fn of listeners) fn(data);
      },
    };
    sockets.set(url, socket);
    return socket;
  };
  io.sockets = sockets;
  return io;
}

test('connect sets token and status online', async (t) => {
  t.after(() => {
    // no-op
  });
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  const statuses = [];
  transport.onStatus((s) => statuses.push(s));
  await transport.connect('jwt-token-123');
  assert.equal(statuses.at(-1), 'online');
  transport.disconnect();
});

test('send emits message:send and resolves with ack message', async () => {
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  await transport.connect('jwt-token-123');
  const result = await transport.send({
    uuid: 'send-uuid-1',
    recipient_id: 2,
    group_id: null,
    body: 'hello',
    sent_at: '2026-11-24T20:00:00.000Z',
  });
  assert.equal(result.uuid, 'send-uuid-1');
  assert.equal(result.seq, 100);
  transport.disconnect();
});

test('send when not connected queues to outbox and rejects', async () => {
  const io = createMockIo();
  const queued = [];
  const transport = createSocketTransport({
    io,
    outbox: { all: () => queued, remove: () => {}, add: (m) => queued.push(m) },
  });
  await assert.rejects(transport.send({ uuid: 'q-1', body: 'x' }), /not connected/);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].uuid, 'q-1');
});

test('sync emits sync:request and resolves with messages', async () => {
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  await transport.connect('jwt-token-123');
  const messages = await transport.sync(0);
  assert.ok(Array.isArray(messages));
  assert.equal(messages.length, 1);
  transport.disconnect();
});

test('sync rejects when not connected', async () => {
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  await assert.rejects(transport.sync(0), /not connected/);
});

test('onMessage receives live message:new events', async () => {
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  await transport.connect('jwt-token-123');
  const received = [];
  transport.onMessage((m) => received.push(m));
  const sockets = io.sockets;
  const socket = [...sockets.values()][0];
  socket._emit('message:new', { message: { uuid: 'live-1', body: 'live' } });
  assert.equal(received.length, 1);
  assert.equal(received[0].uuid, 'live-1');
  transport.disconnect();
});

test('onStatus reports offline after disconnect', async () => {
  const io = createMockIo();
  const transport = createSocketTransport({
    io,
    outbox: { all: () => [], remove: () => {} },
  });
  await transport.connect('jwt-token-123');
  const statuses = [];
  transport.onStatus((s) => statuses.push(s));
  transport.disconnect();
  assert.equal(statuses.at(-1), 'offline');
});
