import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createPreferencesRouter } from '../src/routes/preferences.js';

test('preferences route returns defaults and validates saved themes', async (t) => {
  const saved = new Map();
  const app = express();
  app.use(express.json());
  app.use('/api', createPreferencesRouter({
    requireAuth(req, _res, next) {
      req.user = { id: 12, username: 'sameh' };
      next();
    },
    preferencesRepo: {
      getForUser(userId) {
        return { theme: saved.get(userId) ?? 'ocean' };
      },
      saveForUser(userId, theme) {
        saved.set(userId, theme);
        return { theme };
      },
    },
  }));
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ error: error.message });
  });

  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const baseUrl = `http://127.0.0.1:${server.address().port}/api/preferences`;
  const initial = await fetch(baseUrl);
  assert.deepEqual(await initial.json(), { theme: 'ocean' });

  const update = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ theme: 'midnight' }),
  });
  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), { theme: 'midnight' });

  const darkTheme = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ theme: 'violet-night' }),
  });
  assert.equal(darkTheme.status, 200);
  assert.deepEqual(await darkTheme.json(), { theme: 'violet-night' });

  const invalid = await fetch(baseUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ theme: 'untrusted-color' }),
  });
  assert.equal(invalid.status, 400);
});
