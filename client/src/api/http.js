export const AUTH_STORAGE_KEY = 'messaging-app-auth';
export const AUTH_EXPIRED_EVENT = 'messaging-app:auth-expired';

function storedToken() {
  if (typeof window === 'undefined') return null;

  const saved = window.localStorage.getItem(AUTH_STORAGE_KEY);
  if (!saved) return null;

  try {
    const session = JSON.parse(saved);
    return typeof session?.token === 'string' ? session.token : null;
  } catch {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    return null;
  }
}

function apiPath(path) {
  if (typeof path !== 'string' || path.trim() === '') {
    throw new TypeError('An API path is required');
  }

  const normalized = path.startsWith('/') ? path : `/${path}`;
  return normalized.startsWith('/api/') ? normalized : `/api${normalized}`;
}

export async function apiFetch(path, {
  method = 'GET',
  body,
  headers: suppliedHeaders,
  token,
  authenticated = true,
} = {}) {
  const headers = new Headers(suppliedHeaders);
  if (body !== undefined && !headers.has('content-type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (authenticated && !headers.has('authorization')) {
    const authToken = token ?? storedToken();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
  }

  const response = await fetch(apiPath(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const responseText = await response.text();
  let payload = {};
  if (responseText) {
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error(`Server returned a non-JSON response (${response.status})`);
    }
  }

  if (!response.ok) {
    if (response.status === 401) {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(AUTH_STORAGE_KEY);
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
      }
    }

    const error = new Error(payload?.error || `Request failed with status ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return payload;
}