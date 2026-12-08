import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPreferences, updateTheme } from '../src/api/preferences.js';

test('loads and saves an account theme through the authenticated API', async (t) => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options });
    const body = options.body ? JSON.parse(options.body) : { theme: 'ocean' };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  assert.deepEqual(await loadPreferences(), { theme: 'ocean' });
  assert.deepEqual(await updateTheme('rose'), { theme: 'rose' });
  assert.equal(calls[0].path, '/api/preferences');
  assert.equal(calls[1].options.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[1].options.body), { theme: 'rose' });
});

test('rejects unknown theme IDs', async () => {
  await assert.rejects(updateTheme('dangerously-invalid'), /available chat theme/);
});
