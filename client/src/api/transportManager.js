export function createTransportManager({ socketTransport, restTransport }) {
  for (const [name, candidate] of [
    ['socketTransport', socketTransport],
    ['restTransport', restTransport],
  ]) {
    if (
      typeof candidate?.connect !== 'function'
      || typeof candidate?.disconnect !== 'function'
      || typeof candidate?.send !== 'function'
      || typeof candidate?.sync !== 'function'
      || typeof candidate?.onMessage !== 'function'
      || typeof candidate?.onStatus !== 'function'
      || typeof candidate?.onError !== 'function'
    ) {
      throw new TypeError(`${name} does not implement the transport interface`);
    }
  }
  if (typeof socketTransport.onGroupCreated !== 'function') {
    throw new TypeError('socketTransport must implement onGroupCreated');
  }

  const transports = new Map([
    ['socket.io', socketTransport],
    ['REST', restTransport],
  ]);
  let protocol = 'socket.io';
  let activeTransport = socketTransport;
  let token = null;
  let status = 'offline';
  const messages = new Set();
  const groups = new Set();
  const statuses = new Set();
  const errors = new Set();

  function notifyStatus(nextStatus) {
    status = nextStatus;
    for (const listener of statuses) listener(status);
  }

  for (const candidate of transports.values()) {
    candidate.onMessage((message) => {
      if (candidate === activeTransport) {
        for (const listener of messages) listener(message);
      }
    });
    candidate.onStatus((nextStatus) => {
      if (candidate === activeTransport) notifyStatus(nextStatus);
    });
    candidate.onError((error) => {
      if (candidate === activeTransport) {
        for (const listener of errors) listener(error);
      }
    });
  }

  socketTransport.onGroupCreated((group) => {
    if (activeTransport === socketTransport) {
      for (const listener of groups) listener(group);
    }
  });

  return {
    connect(nextToken) {
      token = nextToken;
      return activeTransport.connect(nextToken);
    },
    disconnect() {
      token = null;
      return activeTransport.disconnect();
    },
    send(message) {
      return activeTransport.send(message);
    },
    sync(afterSeq) {
      return activeTransport.sync(afterSeq);
    },
    async selectProtocol(nextProtocol) {
      const nextTransport = transports.get(nextProtocol);
      if (!nextTransport) {
        throw new RangeError(`Unsupported transport protocol: ${nextProtocol}`);
      }
      if (nextTransport === activeTransport) return;

      const activeToken = token;
      activeTransport.disconnect();
      activeTransport = nextTransport;
      protocol = nextProtocol;
      notifyStatus(activeToken ? 'reconnecting' : 'offline');
      if (activeToken) await activeTransport.connect(activeToken);
    },
    get protocol() {
      return protocol;
    },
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
