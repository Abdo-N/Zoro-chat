export const PROTOCOL_STORAGE_KEY = 'messaging.protocol';
export const SUPPORTED_PROTOCOLS = Object.freeze(['socket', 'rest']);

function isSupportedProtocol(value) {
  return SUPPORTED_PROTOCOLS.includes(value);
}

function getStorage(storage) {
  const target = storage ?? globalThis.localStorage;
  if (!target || typeof target.getItem !== 'function' || typeof target.setItem !== 'function') {
    throw new TypeError('A localStorage-compatible object is required');
  }
  return target;
}

export function readProtocolPreference(storage) {
  const target = getStorage(storage);
  let saved;
  try {
    saved = target.getItem(PROTOCOL_STORAGE_KEY);
  } catch (error) {
    throw new Error('Unable to read the saved transport protocol', { cause: error });
  }

  return isSupportedProtocol(saved) ? saved : 'socket';
}

export function saveProtocolPreference(protocol, storage) {
  if (!isSupportedProtocol(protocol)) {
    throw new RangeError(`Unsupported transport protocol: ${protocol}`);
  }

  const target = getStorage(storage);
  try {
    target.setItem(PROTOCOL_STORAGE_KEY, protocol);
  } catch (error) {
    throw new Error('Unable to save the transport protocol', { cause: error });
  }
}
