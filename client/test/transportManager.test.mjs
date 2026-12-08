import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransportManager } from '../src/api/transportManager.js';

function fakeTransport() {
  const listeners = {
    message: new Set(),
    status: new Set(),
    error: new Set(),
    group: new Set(),
  };
  return {
    calls: [],
    connect(token) {
      this.calls.push(['connect', token]);
      for (const listener of listeners.status) listener('online');
      return Promise.resolve();
    },
    disconnect() {
      this.calls.push(['disconnect']);
      for (const listener of listeners.status) listener('offline');
    },
    send(message) {
      this.calls.push(['send', message]);
      return Promise.resolve(message);
    },
    sync(afterSeq) {
      this.calls.push(['sync', afterSeq]);
      return Promise.resolve([]);
    },
    onMessage(callback) {
      listeners.message.add(callback);
      return () => listeners.message.delete(callback);
    },
    onStatus(callback) {
      listeners.status.add(callback);
      callback('offline');
      return () => listeners.status.delete(callback);
    },
    onError(callback) {
      listeners.error.add(callback);
      return () => listeners.error.delete(callback);
    },
    onGroupCreated(callback) {
      listeners.group.add(callback);
      return () => listeners.group.delete(callback);
    },
    emitMessage(message) {
      for (const listener of listeners.message) listener(message);
    },
  };
}

test('switches protocols, reconnects the active transport, and ignores stale events', async () => {
  const socket = fakeTransport();
  const rest = fakeTransport();
  const manager = createTransportManager({
    socketTransport: socket,
    restTransport: rest,
  });
  const received = [];
  manager.onMessage((message) => received.push(message));

  await manager.connect('jwt-token');
  await manager.selectProtocol('REST');
  socket.emitMessage({ uuid: 'stale-socket-message' });
  rest.emitMessage({ uuid: 'rest-message' });

  assert.equal(manager.protocol, 'REST');
  assert.deepEqual(rest.calls, [['connect', 'jwt-token']]);
  assert.deepEqual(received, [{ uuid: 'rest-message' }]);

  await assert.rejects(manager.selectProtocol('websocket'), /Unsupported transport protocol/);
  await manager.selectProtocol('socket.io');
  assert.equal(manager.protocol, 'socket.io');
  assert.deepEqual(socket.calls, [
    ['connect', 'jwt-token'],
    ['disconnect'],
    ['connect', 'jwt-token'],
  ]);
});
