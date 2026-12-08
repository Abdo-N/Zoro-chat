import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { once } from 'node:events';
import { createGifsRouter } from '../src/routes/gifs.js';

async function startServer(t, options) {
  const app = express();
  app.use('/api', createGifsRouter(options));
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  return `http://127.0.0.1:${server.address().port}/api`;
}

const requireAuth = (req, res, next) => {
  if (req.get('authorization') !== 'Bearer test-token') {
    return res.status(401).json({ error: 'Authentication required' });
  }
  return next();
};

test('GIPHY media proxy allows authenticated CDN downloads only', async (t) => {
  const gifBytes = Buffer.from('GIF89a-test-data');
  let fetchOptions;
  const baseUrl = await startServer(t, {
    requireAuth,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://media3.giphy.com/preview.gif');
      fetchOptions = options;
      return new Response(gifBytes, { headers: { 'content-type': 'image/gif' } });
    },
  });
  const headers = { Authorization: 'Bearer test-token' };
  const mediaUrl = 'https://media3.giphy.com/preview.gif';
  const media = await fetch(
    `${baseUrl}/gifs/media?url=${encodeURIComponent(mediaUrl)}`,
    { headers },
  );
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/gif');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), gifBytes);
  assert.deepEqual(fetchOptions, { redirect: 'error' });
});

test('GIPHY media proxy stops oversized downloads at the attachment limit', async (t) => {
  const baseUrl = await startServer(t, {
    requireAuth,
    fetchImpl: async () => new Response(Buffer.alloc(5_000_001, 1), {
      headers: { 'content-type': 'image/gif' },
    }),
  });
  const media = await fetch(
    `${baseUrl}/gifs/media?url=${encodeURIComponent('https://media.giphy.com/large.gif')}`,
    { headers: { Authorization: 'Bearer test-token' } },
  );
  assert.equal(media.status, 413);
});

test('GIPHY media proxy requires auth and rejects non-GIPHY hosts', async (t) => {
  let fetchCalled = false;
  const baseUrl = await startServer(t, {
    requireAuth,
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('Unexpected media request');
    },
  });

  const unauthorized = await fetch(
    `${baseUrl}/gifs/media?url=${encodeURIComponent('https://media.giphy.com/gif.gif')}`,
  );
  assert.equal(unauthorized.status, 401);

  const invalidMedia = await fetch(
    `${baseUrl}/gifs/media?url=${encodeURIComponent('https://giphy.com.example.net/image.gif')}`,
    { headers: { Authorization: 'Bearer test-token' } },
  );
  assert.equal(invalidMedia.status, 400);
  assert.equal(fetchCalled, false);
});
