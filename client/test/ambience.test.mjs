import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AMBIENCE,
  getAmbienceForAccount,
  saveAmbienceForAccount,
} from '../src/state/ambience.js';

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test('chat ambience persists by account and validates saved choices', () => {
  const storage = createStorage();
  saveAmbienceForAccount(storage, 3, { season: 'autumn', weather: 'leaves' });
  assert.deepEqual(getAmbienceForAccount(storage, 3), { season: 'autumn', weather: 'leaves' });
  assert.deepEqual(getAmbienceForAccount(storage, 4), DEFAULT_AMBIENCE);
  assert.throws(
    () => saveAmbienceForAccount(storage, 3, { season: 'monsoon', weather: 'snow' }),
    /available season/,
  );
  assert.throws(() => getAmbienceForAccount(storage, 0), /signed-in account/);
});

test('invalid ambience storage falls back safely and can be replaced', () => {
  const storage = createStorage({ 'zoro-chat-ambience': 'null' });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(getAmbienceForAccount(storage, 3), DEFAULT_AMBIENCE);
    saveAmbienceForAccount(storage, 3, { season: 'winter', weather: 'snow' });
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(getAmbienceForAccount(storage, 3), { season: 'winter', weather: 'snow' });
});
