import { AUTH_STORAGE_KEY } from './http.js';
import { encodeImageFile } from './attachment.js';

const GIPHY_SEARCH_URL = 'https://api.giphy.com/v1/gifs/search';
const GIPHY_API_KEY = import.meta.env?.VITE_GIPHY_API_KEY;

function isGiphyMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && (url.hostname === 'giphy.com' || url.hostname.endsWith('.giphy.com'));
  } catch {
    return false;
  }
}

function sessionToken() {
  if (typeof window === 'undefined') return null;
  try {
    const session = JSON.parse(window.localStorage.getItem(AUTH_STORAGE_KEY) || 'null');
    return typeof session?.token === 'string' ? session.token : null;
  } catch {
    return null;
  }
}

export async function searchGiphyGifs(query, {
  apiKey = GIPHY_API_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof query !== 'string' || query.trim().length === 0 || query.trim().length > 50) {
    throw new TypeError('Enter a search term between 1 and 50 characters');
  }
  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    throw new Error('Add VITE_GIPHY_API_KEY to client/.env.local and restart Vite');
  }

  const url = new URL(GIPHY_SEARCH_URL);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('q', query.trim());
  url.searchParams.set('limit', '20');
  url.searchParams.set('rating', 'g');
  url.searchParams.set('bundle', 'messaging_non_clips');

  let response;
  let payload;
  try {
    response = await fetchImpl(url);
    payload = await response.json();
  } catch {
    throw new Error('GIPHY search is temporarily unavailable');
  }
  if (!response.ok) {
    throw new Error(payload?.meta?.msg || `GIPHY search failed (${response.status})`);
  }
  if (!Array.isArray(payload?.data)) {
    throw new Error('GIPHY returned an invalid search result');
  }

  return payload.data.flatMap((gif) => {
    const previewUrl = gif?.images?.fixed_width_small?.url
      || gif?.images?.fixed_width?.url;
    const mediaUrl = gif?.images?.fixed_width?.url || previewUrl;
    if (!isGiphyMediaUrl(previewUrl) || !isGiphyMediaUrl(mediaUrl)) return [];
    return [{
      id: String(gif.id),
      title: typeof gif.title === 'string' && gif.title.trim() ? gif.title : 'GIF',
      previewUrl,
      downloadUrl: `/api/gifs/media?url=${encodeURIComponent(mediaUrl)}`,
    }];
  });
}

export async function downloadGiphyGif(gif) {
  if (
    !gif
    || typeof gif.downloadUrl !== 'string'
    || !gif.downloadUrl.startsWith('/api/gifs/media?url=')
  ) {
    throw new TypeError('Choose a GIF from the GIPHY search results');
  }

  const token = sessionToken();
  const response = await fetch(gif.downloadUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    let message = `Could not download GIF (${response.status})`;
    try {
      const payload = await response.json();
      if (typeof payload?.error === 'string') message = payload.error;
    } catch {
      // Keep the status-based error when the server response is not JSON.
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  return encodeImageFile({
    type: 'image/gif',
    name: `${gif.title || 'giphy-gif'}.gif`,
    size: blob.size,
    arrayBuffer: () => blob.arrayBuffer(),
  });
}
