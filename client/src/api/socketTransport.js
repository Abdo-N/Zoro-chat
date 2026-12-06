// socketTransport.js: Socket.IO transport implementing the same interface as restTransport.
// connect, disconnect, send, sync, onMessage, onStatus, onError.
// ChatScreen must not know which transport is active.
import { io as defaultIo } from 'socket.io-client';

// Transport dependency checks, mirroring restTransport.
function requireTransportDependencies({ outbox }) {
  if (!outbox || typeof outbox.all !== 'function' || typeof outbox.remove !== 'function') {
    throw new TypeError('An outbox with all() and remove() methods is required');
  }
}

export function createSocketTransport({
  baseUrl = '',
  outbox,
  io: ioImpl = defaultIo,
} = {}) {
  requireTransportDependencies({ outbox });

  let socket = null;
  let token = null;
  let active = false;
  let status = 'offline';
  const messages = new Set();
  const statuses = new Set();
  const errors = new Set();

  function setStatus(nextStatus) {
    if (status === nextStatus) return;
    status = nextStatus;
    for (const listener of statuses) listener(status);
  }

  function reportError(error) {
    for (const listener of errors) listener(error);
  }

  function stopConnection() {
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    active = false;
    token = null;
    setStatus('offline');
  }

  async function connect(nextToken) {
    if (typeof nextToken !== 'string' || nextToken.trim() === '') {
      throw new TypeError('A non-empty token is required');
    }

    stopConnection();
    token = nextToken;
    active = true;

    // Connect to the Socket.IO server on the same host as this page, port 3000.
    // This works both on localhost and from other devices on the same network.
    const socketUrl = typeof window !== 'undefined'
      ? `${window.location.protocol}//${window.location.hostname}:3000`
      : baseUrl || 'http://localhost:3000';

    socket = ioImpl(socketUrl, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    socket.on('connect', () => {
      setStatus('online');
    });

    socket.on('disconnect', () => {
      setStatus('offline');
      if (active) {
        reportError(new Error('Socket disconnected'));
      }
    });

    socket.on('connect_error', (error) => {
      setStatus('offline');
      reportError(error);
    });

    // Incoming live message from the server (message:new).
    socket.on('message:new', (data) => {
      if (!data || !data.message) return;
      for (const listener of messages) listener(data.message);
    });

    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (error) => {
        stopConnection();
        reject(error);
      });
      setTimeout(() => {
        if (!socket || !socket.connected) {
          stopConnection();
          reject(new Error('Socket connection timed out'));
        }
      }, 10000);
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

    return new Promise((resolve, reject) => {
      socket.emit('message:send', {
        uuid: message.uuid,
        recipient_id: message.recipient_id ?? null,
        group_id: message.group_id ?? null,
        body: message.body,
        sent_at: message.sent_at,
      }, (ack) => {
        if (!ack || !ack.ok) {
          reject(new Error(ack?.error?.message || 'Send failed'));
          return;
        }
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

    return new Promise((resolve, reject) => {
      socket.emit('sync:request', { afterSeq, limit: 100 }, (ack) => {
        if (!ack || !ack.ok) {
          reject(new Error(ack?.error?.message || 'Sync failed'));
          return;
        }
        resolve(ack.messages || []);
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
