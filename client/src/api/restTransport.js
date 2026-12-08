class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function requireTransportDependencies({ outbox, fetchImpl, pollIntervalMs }) {
  if (!outbox || typeof outbox.all !== 'function' || typeof outbox.remove !== 'function') {
    throw new TypeError('An outbox with all() and remove() methods is required');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A Fetch-compatible function is required');
  }
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1) {
    throw new RangeError('pollIntervalMs must be a positive integer');
  }
}

export function createRestTransport({
  baseUrl = '',
  outbox,
  getLastSeq = () => 0,
  fetchImpl = globalThis.fetch,
  pollIntervalMs = 1000,
} = {}) {
  requireTransportDependencies({ outbox, fetchImpl, pollIntervalMs });
  if (typeof getLastSeq !== 'function') {
    throw new TypeError('getLastSeq must be a function');
  }

  let token = null;
  let active = false;
  let busy = false;
  let pollTimer = null;
  let status = 'offline';
  const messages = new Set();
  const statuses = new Set();
  const errors = new Set();
  const inFlight = new Map();

  function setStatus(nextStatus) {
    if (status === nextStatus) return;
    status = nextStatus;
    for (const listener of statuses) listener(status);
  }

  function reportError(error) {
    for (const listener of errors) listener(error);
  }

  function stopAfterUnauthorized() {
    active = false;
    token = null;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    setStatus('offline');
  }

  async function request(path, { method = 'GET', body, signal } = {}) {
    if (!token) throw new Error('REST transport is not connected');

    const headers = {
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error(`REST server returned invalid JSON (${response.status})`, { cause: error });
    }

    if (!response.ok) {
      throw new HttpError(
        response.status,
        typeof payload?.error === 'string'
          ? payload.error
          : `REST request failed with status ${response.status}`,
      );
    }
    return payload;
  }

  async function send(message) {
    if (!message || typeof message.uuid !== 'string' || message.uuid.length === 0) {
      throw new TypeError('A message with a UUID is required');
    }
    if (inFlight.has(message.uuid)) return inFlight.get(message.uuid);

    const payload = {
      uuid: message.uuid,
      recipient_id: message.recipient_id ?? null,
      group_id: message.group_id ?? null,
      body: message.body,
      sent_at: message.sent_at,
      ...(message.attachment ? { attachment: message.attachment } : {}),
    };
    const sending = request('/api/messages', { method: 'POST', body: payload })
      .then((result) => {
        if (!result?.message || result.message.uuid !== message.uuid) {
          throw new Error('REST server returned an invalid message acknowledgement');
        }
        if (active) setStatus('online');
        return result.message;
      })
      .catch((error) => {
        if (active) {
          if (error.status === 401) {
            stopAfterUnauthorized();
          } else if (!Number.isInteger(error.status) || error.status >= 500) {
            setStatus('offline');
          }
          reportError(error);
        }
        throw error;
      })
      .finally(() => inFlight.delete(message.uuid));

    inFlight.set(message.uuid, sending);
    return sending;
  }

  async function sync(afterSeq) {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw new RangeError('afterSeq must be a non-negative integer');
    }
    const result = await request(`/api/messages?after=${afterSeq}`);
    if (!Array.isArray(result?.messages)) {
      throw new Error('REST server returned an invalid sync response');
    }
    return result.messages;
  }

  async function poll() {
    if (!active || busy) return;
    busy = true;
    if (status !== 'online') setStatus('reconnecting');

    try {
      for (const queuedMessage of await outbox.all()) {
        let acknowledged;
        try {
          acknowledged = await send(queuedMessage);
        } catch (error) {
          if (error.status === 401) throw error;
          continue;
        }

        try {
          await outbox.remove(queuedMessage.uuid);
        } catch (error) {
          reportError(error);
          continue;
        }
        if (!active) break;
        for (const listener of messages) listener(acknowledged);
      }

      if (!active) return;
      const incoming = await sync(getLastSeq());
      if (!active) return;
      for (const message of incoming) {
        for (const listener of messages) listener(message);
      }
      setStatus('online');
    } catch (error) {
      if (active) {
        if (error.status === 401) {
          stopAfterUnauthorized();
        } else {
          setStatus('offline');
        }
        reportError(error);
      }
    } finally {
      busy = false;
      if (active) pollTimer = setTimeout(poll, pollIntervalMs);
    }
  }

  function disconnect() {
    active = false;
    token = null;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    setStatus('offline');
  }

  return {
    async connect(nextToken) {
      if (typeof nextToken !== 'string' || nextToken.length === 0) {
        throw new TypeError('A non-empty token is required');
      }
      disconnect();
      token = nextToken;
      active = true;
      await poll();
    },

    disconnect,

    send,

    onMessage(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      messages.add(callback);
      return () => messages.delete(callback);
    },

    onStatus(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      statuses.add(callback);
      callback(status);
      return () => statuses.delete(callback);
    },

    onError(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      errors.add(callback);
      return () => errors.delete(callback);
    },

    sync,
  };
}