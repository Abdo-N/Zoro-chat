import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTH_EXPIRED_EVENT,
  AUTH_STORAGE_KEY,
  apiFetch,
} from '../src/api/http.js';

function installBrowser({ savedSession } = {}) {
  const values = new Map();
  const listeners = new Map();
  const events = [];
  if (savedSession) values.set(AUTH_STORAGE_KEY, JSON.stringify(savedSession));

  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  globalThis.window = {
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    dispatchEvent(event) {
      events.push(event);
      listeners.get(event.type)?.(event);
      return true;
    },
  };

  return {
    values,
    events,
    restore() {
      globalThis.window = originalWindow;
      globalThis.fetch = originalFetch;
    },
  };
}

test('apiFetch adds a saved bearer token and JSON-encodes request bodies', async (t) => {
  const browser = installBrowser({
    savedSession: { user: { id: 1, username: 'sameh' }, token: 'test-token' },
  });
  t.after(browser.restore);
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/users');
    assert.equal(options.headers.get('authorization'), 'Bearer test-token');
    assert.equal(options.headers.get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(options.body), { active: true });
    return new Response(JSON.stringify({ users: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  assert.deepEqual(await apiFetch('/users', { method: 'POST', body: { active: true } }), {
    users: [],
  });
});

test('apiFetch surfaces API errors and clears authentication on 401', async (t) => {
  const browser = installBrowser({
    savedSession: { user: { id: 1, username: 'sameh' }, token: 'expired-token' },
  });
  t.after(browser.restore);
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Invalid or expired token' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

  await assert.rejects(apiFetch('/users'), (error) => {
    assert.equal(error.status, 401);
    assert.equal(error.message, 'Invalid or expired token');
    return true;
  });
  assert.equal(browser.values.has(AUTH_STORAGE_KEY), false);
  assert.equal(browser.events[0].type, AUTH_EXPIRED_EVENT);
});
