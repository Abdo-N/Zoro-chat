// transport.js: the shared Transport interface and factory (Abdo + Belal).
// Both concrete transports implement exactly this shape, so screens never
// know which protocol is active:
//
//   connect(token)            open + authenticate with the JWT
//   disconnect()              close and stop polling/listeners
//   send(msg) -> message      resolves on ack / REST 201|200 with the stored
//                             message (same uuid on outbox retries)
//   sync(afterSeq) -> [msg]   everything visible with seq > afterSeq
//   onMessage(cb)             live push / poll results
//   onStatus(cb)              'online' | 'offline' | 'reconnecting'
//   onError(cb)               transport-level failures
//   onGroupCreated(cb)        socket-only event, surfaced by the manager
//
// createTransport() is the factory the store uses: it validates both
// candidates against the interface and returns a manager that delegates to
// the active transport and can switch protocols mid-session.
import { createTransportManager } from './transportManager.js';

export const TRANSPORT_PROTOCOLS = Object.freeze(['socket.io', 'REST']);

export function createTransport({ socketTransport, restTransport } = {}) {
  if (!socketTransport || !restTransport) {
    throw new TypeError('createTransport requires socketTransport and restTransport');
  }
  return createTransportManager({ socketTransport, restTransport });
}
