import { Router } from 'express';

const MAX_GIF_BYTES = 5_000_000;

function isGiphyMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && (url.hostname === 'giphy.com' || url.hostname.endsWith('.giphy.com'));
  } catch {
    return false;
  }
}

async function readBoundedBody(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);

  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, totalBytes);
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
}

export function createGifsRouter({ requireAuth, fetchImpl = globalThis.fetch } = {}) {
  if (typeof requireAuth !== 'function' || typeof fetchImpl !== 'function') {
    throw new TypeError('Authentication middleware and fetch are required');
  }

  const router = Router();
  router.use(requireAuth);

  router.get('/gifs/media', async (req, res) => {
    const mediaUrl = req.query.url;
    if (typeof mediaUrl !== 'string' || !isGiphyMediaUrl(mediaUrl)) {
      return res.status(400).json({ error: 'A valid GIPHY media URL is required' });
    }

    try {
      const response = await fetchImpl(mediaUrl, { redirect: 'error' });
      if (!response.ok) {
        return res.status(502).json({ error: 'Could not download the selected GIF from GIPHY' });
      }
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('image/gif')) {
        return res.status(502).json({ error: 'GIPHY returned an unsupported GIF format' });
      }

      const contentLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_GIF_BYTES) {
        return res.status(413).json({ error: 'GIFs must be 5 MB or smaller' });
      }

      const bytes = await readBoundedBody(response, MAX_GIF_BYTES);
      if (bytes === null) {
        return res.status(413).json({ error: 'GIFs must be 5 MB or smaller' });
      }
      if (!['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) {
        return res.status(502).json({ error: 'GIPHY returned invalid GIF data' });
      }

      res.set('Cache-Control', 'private, max-age=3600');
      res.type('image/gif');
      return res.send(bytes);
    } catch {
      return res.status(502).json({ error: 'Could not download the selected GIF from GIPHY' });
    }
  });

  return router;
}
