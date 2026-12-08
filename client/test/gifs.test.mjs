import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_STORAGE_KEY } from '../src/api/http.js';
import { downloadGiphyGif, searchGiphyGifs } from '../src/api/gifs.js';

test('GIPHY search uses the browser API and selected GIFs become message attachments', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const calls = [];
  const gifBytes = Buffer.from('GIF89a-test-data');
  globalThis.window = {
    localStorage: {
      getItem: (key) => (key === AUTH_STORAGE_KEY
        ? JSON.stringify({ token: 'test-token' })
        : null),
    },
  };
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ input: String(input), options });
    return new Response(gifBytes, { headers: { 'content-type': 'image/gif' } });
  };
  const searchFetch = async (input) => {
    calls.push({ input: String(input), options: {} });
    return new Response(JSON.stringify({
      data: [{
        id: 'gif-1',
        title: 'Happy cat',
        images: {
          fixed_width_small: { url: 'https://media0.giphy.com/preview.gif' },
          fixed_width: { url: 'https://media.giphy.com/selected.gif' },
        },
      }],
    }), { headers: { 'content-type': 'application/json' } });
  };

  try {
    const results = await searchGiphyGifs(' cats ', {
      apiKey: 'public-test-key',
      fetchImpl: searchFetch,
    });
    assert.equal(results.length, 1);
    const searchUrl = new URL(calls[0].input);
    assert.equal(searchUrl.origin, 'https://api.giphy.com');
    assert.equal(searchUrl.searchParams.get('q'), 'cats');
    assert.equal(searchUrl.searchParams.get('api_key'), 'public-test-key');
    assert.equal(searchUrl.searchParams.get('rating'), 'g');
    assert.equal(searchUrl.searchParams.get('bundle'), 'messaging_non_clips');

    const attachment = await downloadGiphyGif(results[0]);
    assert.equal(attachment.mimeType, 'image/gif');
    assert.equal(attachment.fileName, 'Happy cat.gif');
    assert.equal(Buffer.from(attachment.data, 'base64').toString(), gifBytes.toString());
    assert.match(calls[1].input, /^\/api\/gifs\/media\?url=/);
    assert.equal(calls[1].options.headers.Authorization, 'Bearer test-token');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

test('GIPHY search reports missing client configuration and discards non-GIPHY media URLs', async () => {
  await assert.rejects(searchGiphyGifs('cats', { apiKey: '' }), /VITE_GIPHY_API_KEY/);
  const results = await searchGiphyGifs('cats', {
    apiKey: 'public-test-key',
    fetchImpl: async () => new Response(JSON.stringify({
      data: [{
        id: 'untrusted',
        images: {
          fixed_width: { url: 'https://example.net/tracker.gif' },
        },
      }],
    }), { headers: { 'content-type': 'application/json' } }),
  });
  assert.deepEqual(results, []);
});
