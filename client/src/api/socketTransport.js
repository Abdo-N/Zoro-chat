// socketTransport.js: Socket.IO transport implementing the same interface as restTransport.
// connect, disconnect, send, sync, onMessage, onStatus, onError.
// ChatScreen must not know which transport is active.
import { io } from 'socket.io-client';

export const LAST_SEQ_STORAGE_PREFIX = 'messaging-app-last-seq:';
export const LAST_DELETION_STORAGE_PREFIX = 'messaging-app-last-deletion:';

function userIdFromToken(token) {
  try {
    const encodedPayload = token.split('.')[1];
    if (!encodedPayload) return null;
    const base64 = encodedPayload.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return Number.isSafeInteger(payload.id) && payload.id > 0 ? payload.id : null;
  } catch {
    return null;
  }
}

// Transport dependency checks, mirroring restTransport.
function requireTransportDependencies({ outbox }) {
  if (!outbox || typeof outbox.all !== 'function' || typeof outbox.remove !== 'function') {
    throw new TypeError('An outbox with all() and remove() methods is required');
  }
}

export function createSocketTransport({
  baseUrl = '',
  outbox,
  ioFactory = io,
} = {}) {
  requireTransportDependencies({ outbox });

  let socket = null;
  let active = false;
  let status = 'offline';
  let cursorUserId = null;
  let lastSeq = 0;
  let lastDeletionId = 0;
  const messages = new Set();
  const groups = new Set();
  const statuses = new Set();
  const errors = new Set();

  function cursorStorageKey() {
    return cursorUserId === null
      ? null
      : `${LAST_SEQ_STORAGE_PREFIX}${cursorUserId}`;
  }

  function deletionCursorStorageKey() {
    return cursorUserId === null
      ? null
      : `${LAST_DELETION_STORAGE_PREFIX}${cursorUserId}`;
  }

  function readLastSeq() {
    const key = cursorStorageKey();
    if (!key || typeof window === 'undefined') return 0;

    try {
      const saved = window.localStorage.getItem(key);
      if (saved === null) return 0;
      const value = Number(saved);
      if (Number.isSafeInteger(value) && value >= 0) return value;
      window.localStorage.removeItem(key);
      reportError(new Error('Invalid saved sync cursor; starting message sync from the beginning'));
    } catch (error) {
      reportError(new Error(`Could not read the saved sync cursor: ${error.message}`));
    }

    return 0;
  }

  function rememberMessage(message) {
    if (!Number.isSafeInteger(message?.seq) || message.seq < 0 || message.seq <= lastSeq) {
      return;
    }

    lastSeq = message.seq;
    const key = cursorStorageKey();
    if (!key || typeof window === 'undefined') return;

    try {
      window.localStorage.setItem(key, String(lastSeq));
    } catch (error) {
      reportError(new Error(`Could not save the message sync cursor: ${error.message}`));
    }
  }

  function readLastDeletionId() {
    const key = deletionCursorStorageKey();
    if (!key || typeof window === 'undefined') return 0;
    try {
      const saved = window.localStorage.getItem(key);
      if (saved === null) return 0;
      const value = Number(saved);
      if (Number.isSafeInteger(value) && value >= 0) return value;
      window.localStorage.removeItem(key);
      reportError(new Error('Invalid saved deletion cursor; starting deletion sync from the beginning'));
    } catch (error) {
      reportError(new Error(`Could not read the saved deletion cursor: ${error.message}`));
    }
    return 0;
  }

  function rememberDeletion(message) {
    if (
      !Number.isSafeInteger(message?.deletion_id)
      || message.deletion_id <= lastDeletionId
    ) return;
    lastDeletionId = message.deletion_id;
    const key = deletionCursorStorageKey();
    if (!key || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(key, String(lastDeletionId));
    } catch (error) {
      reportError(new Error(`Could not save the message deletion cursor: ${error.message}`));
    }
  }

  function publishMessage(message) {
    rememberMessage(message);
    if (message?.deleted) rememberDeletion(message);
    for (const listener of messages) listener(message);
  }

  function setStatus(nextStatus) {
    if (status === nextStatus) return;
    status = nextStatus;
    for (const listener of statuses) listener(status);
  }

  function reportError(error) {
    for (const listener of errors) listener(error);
  }

  function stopConnection() {
    const previousSocket = socket;
    active = false;
    socket = null;
    cursorUserId = null;
    lastDeletionId = 0;
    if (previousSocket) previousSocket.disconnect();
    setStatus('offline');
  }

  async function connect(nextToken) {
    if (typeof nextToken !== 'string' || nextToken.trim() === '') {
      throw new TypeError('A non-empty token is required');
    }

    stopConnection();
    cursorUserId = userIdFromToken(nextToken);
    lastSeq = readLastSeq();
    lastDeletionId = readLastDeletionId();
    active = true;
    setStatus('reconnecting');

    // Connect to the Socket.IO server on the same host as this page, port 3000.
    // This works both on localhost and from other devices on the same network.
    const socketUrl = typeof window !== 'undefined'
      ? `${window.location.protocol}//${window.location.hostname}:3000`
      : baseUrl || 'http://localhost:3000';

    const connectingSocket = ioFactory(socketUrl, {
      auth: { token: nextToken },
      transports: ['websocket', 'polling'],
    });
    socket = connectingSocket;

    connectingSocket.on('connect', () => {
      setStatus('online');
      sync(lastSeq)
        .then(async (syncedMessages) => {
          if (!active || socket !== connectingSocket) return;
          for (const message of syncedMessages) publishMessage(message);
          const deletionPage = await syncDeletions(lastDeletionId);
          if (!active || socket !== connectingSocket) return;
          for (const message of deletionPage.messages) publishMessage(message);
          if (deletionPage.nextCursor > lastDeletionId) {
            lastDeletionId = deletionPage.nextCursor;
            const key = deletionCursorStorageKey();
            if (key && typeof window !== 'undefined') {
              try {
                window.localStorage.setItem(key, String(lastDeletionId));
              } catch (error) {
                reportError(new Error(`Could not save the message deletion cursor: ${error.message}`));
              }
            }
          }
        })
        .catch((error) => {
          reportError(new Error(`Message sync after connect failed: ${error.message}`));
        });
    });

    connectingSocket.on('disconnect', (reason) => {
      if (active && socket === connectingSocket) {
        setStatus('reconnecting');
        reportError(new Error(`Socket disconnected: ${reason}`));
      } else {
        setStatus('offline');
      }
    });

    connectingSocket.on('connect_error', (error) => {
      setStatus('reconnecting');
      reportError(error);
    });
    connectingSocket.io.on('reconnect_attempt', () => {
      if (active && socket === connectingSocket) setStatus('reconnecting');
    });

    // Incoming live message from the server (message:new).
    connectingSocket.on('message:new', (data) => {
      if (
        !active
        || socket !== connectingSocket
        || !data?.message
        || typeof data.message !== 'object'
      ) return;
      publishMessage(data.message);
    });

    connectingSocket.on('message:deleted', (data) => {
      if (
        !active
        || socket !== connectingSocket
        || !data?.message
        || typeof data.message !== 'object'
      ) return;
      publishMessage(data.message);
    });

    connectingSocket.on('message:updated', (data) => {
      if (
        !active
        || socket !== connectingSocket
        || !data?.message
        || typeof data.message !== 'object'
      ) return;
      publishMessage(data.message);
    });

    connectingSocket.on('group:created', (data) => {
      if (!active || socket !== connectingSocket || !data?.group || typeof data.group !== 'object') {
        return;
      }
      for (const listener of groups) listener(data.group);
    });

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (socket === connectingSocket && !connectingSocket.connected) {
          reject(new Error('Socket connection timed out'));
        } else if (socket !== connectingSocket) {
          reject(new Error('Socket connection was closed before connecting'));
        }
      }, 10000);

      connectingSocket.once('connect', () => {
        clearTimeout(timeout);
        resolve();
      });
      connectingSocket.once('connect_error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
  }

  function disconnect() {
    stopConnection();
  }

  async function send(message) {
    if (!message || typeof message.uuid !== 'string' || message.uuid.length === 0) {
      throw new TypeError('A message with a UUID is required');
    }

    if (!active || !socket) {
      // Queue for later delivery when reconnected.
      outbox.add(message);
      throw new Error('Socket not connected');
    }

    const connectedSocket = socket;
    return new Promise((resolve, reject) => {
      connectedSocket.emit('message:send', {
        uuid: message.uuid,
        recipient_id: message.recipient_id ?? null,
        group_id: message.group_id ?? null,
        body: message.body,
        sent_at: message.sent_at,
        attachment: message.attachment ?? null,
        ...(message.poll ? { poll: message.poll } : {}),
      }, (ack) => {
        if (!ack || !ack.ok) {
          reject(new Error(ack?.error?.message || 'Send failed'));
          return;
        }
        publishMessage(ack.message);
        resolve(ack.message);
      });
    });
  }

  async function sync(afterSeq) {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw new RangeError('afterSeq must be a non-negative integer');
    }

    if (!active || !socket) {
      throw new Error('Socket transport is not connected');
    }

    const connectedSocket = socket;
    return new Promise((resolve, reject) => {
      connectedSocket.emit('sync:request', { afterSeq, limit: 100 }, (ack) => {
        if (!ack || !ack.ok) {
          reject(new Error(ack?.error?.message || 'Sync failed'));
          return;
        }
        if (!Array.isArray(ack.messages)) {
          reject(new Error('Sync response did not contain a message list'));
          return;
        }
        for (const message of ack.messages) rememberMessage(message);
        resolve(ack.messages);
      });
    });
  }

  async function syncDeletions(afterId) {
    if (!Number.isSafeInteger(afterId) || afterId < 0) {
      throw new RangeError('afterId must be a non-negative integer');
    }
    if (!active || !socket) {
      throw new Error('Socket transport is not connected');
    }

    const connectedSocket = socket;
    return new Promise((resolve, reject) => {
      connectedSocket.emit('sync:deletions', { afterId, limit: 100 }, (ack) => {
        if (!ack || !ack.ok) {
          reject(new Error(ack?.error?.message || 'Deletion sync failed'));
          return;
        }
        if (
          !Array.isArray(ack.messages)
          || !Number.isSafeInteger(ack.nextCursor)
          || ack.nextCursor < afterId
        ) {
          reject(new Error('Deletion sync response was invalid'));
          return;
        }
        for (const message of ack.messages) rememberDeletion(message);
        resolve({ messages: ack.messages, nextCursor: ack.nextCursor });
      });
    });
  }

  return {
    connect,
    disconnect,
    send,
    sync,
    onMessage(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      messages.add(callback);
      return () => messages.delete(callback);
    },
    onGroupCreated(callback) {
      if (typeof callback !== 'function') throw new TypeError('callback must be a function');
      groups.add(callback);
      return () => groups.delete(callback);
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
  };
}
