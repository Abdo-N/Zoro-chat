import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_STORAGE_KEY,
  readProtocolPreference,
  saveProtocolPreference,
} from '../src/api/protocolPreference.js';

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

test('protocol preference defaults to Socket.IO and persists supported choices', () => {
  const storage = createStorage();
  assert.equal(readProtocolPreference(storage), 'socket');

  saveProtocolPreference('rest', storage);
  assert.equal(storage.getItem(PROTOCOL_STORAGE_KEY), 'rest');
  assert.equal(readProtocolPreference(storage), 'rest');
});

test('invalid saved values default safely and invalid values cannot be saved', () => {
  const storage = createStorage({ [PROTOCOL_STORAGE_KEY]: 'unknown' });
  assert.equal(readProtocolPreference(storage), 'socket');
  assert.throws(() => saveProtocolPreference('websocket', storage), /Unsupported/);
});

test('storage failures surface explicit errors', () => {
  const failingStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };
  assert.throws(() => readProtocolPreference(failingStorage), /Unable to read/);
  assert.throws(() => saveProtocolPreference('rest', failingStorage), /Unable to save/);
});
