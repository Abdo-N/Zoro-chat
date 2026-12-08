import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocalProfile, saveLocalProfile } from '../src/state/localProfiles.js';

function installWindow() {
  const originalWindow = globalThis.window;
  const values = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  };
  return {
    restore() {
      globalThis.window = originalWindow;
    },
  };
}

test('local contact profiles are scoped to the signed-in account and peer', (t) => {
  const browser = installWindow();
  t.after(browser.restore);

  saveLocalProfile(3, 'user:8', {
    nickname: '  Bestie  ',
    avatar: 'data:image/png;base64,abc',
  });
  assert.deepEqual(getLocalProfile(3, 'user:8'), {
    nickname: 'Bestie',
    avatar: 'data:image/png;base64,abc',
  });
  assert.deepEqual(getLocalProfile(4, 'user:8'), {});
  assert.deepEqual(getLocalProfile(3, 'user:9'), {});
});

test('local profile saving rejects invalid account IDs and non-image data', (t) => {
  const browser = installWindow();
  t.after(browser.restore);
  assert.throws(() => saveLocalProfile(0, 'self', {}), /account/);
  assert.throws(
    () => saveLocalProfile(3, 'self', { avatar: 'javascript:alert(1)' }),
    /invalid or too large/,
  );
});
