import { Server } from 'socket.io';
import { sendMessage, syncForUser, ServiceError } from '../services/messageService.js';

// Attaches Socket.IO to the given HTTP server and registers all socket handlers.
// Returns the io instance so callers (e.g. index.js) can keep a reference.
export function attachSocketIo(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowEIO3: true,
  });

  // Stub socket auth verifier.
  // Accepts any non-empty token from the handshake auth and attaches a stub user.
  // Real JWT verification replaces this later (sender_id comes from the verified JWT).
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || token.trim() === '') {
      return next(new Error('Authentication required: provide a token'));
    }
    socket.user = { id: 1, username: 'stub-user' };
    next();
  });

  io.on('connection', (socket) => {
    const { id: socketId, user } = socket;
    console.log(`socket connected: ${socketId} user=${user.id}`);

    // Put this socket in the user's personal room so we can push messages to them directly.
    socket.join(`user:${user.id}`);

    // Log every disconnection so we can confirm each socket is handled independently.
    socket.on('disconnect', (reason) => {
      console.log(`socket disconnected: ${socketId} user=${user.id} reason=${reason}`);
    });

    // Handles client-sent messages.
    socket.on('message:send', async (payload, callback) => {
      const { id: socketId2, user: currentUser } = socket;
      try {
        // Reject malformed payloads without crashing the socket or affecting other clients.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new ServiceError(400, 'message:send requires a JSON payload');
        }

        const { uuid, recipient_id, group_id, body, sent_at } = payload;
        const result = await sendMessage(currentUser.id, {
          uuid,
          recipient_id,
          group_id,
          body,
          sent_at,
        });

        const { message, created } = result;

        // Only push live delivery when this is a brand-new message.
        // Retries with an existing uuid must not rebroadcast to other clients.
        if (created) {
          const rooms = [];
          if (message.group_id) {
            // Group message: broadcast to the group room.
            rooms.push(`group:${message.group_id}`);
          } else if (message.recipient_id) {
            // Direct message: deliver to the recipient's personal room.
            rooms.push(`user:${message.recipient_id}`);
          }
          // Also deliver to the sender's room so their other devices update.
          rooms.push(`user:${currentUser.id}`);
          for (const room of rooms) {
            io.to(room).emit('message:new', { message });
          }
        }

        // Acknowledge success to the sender. Include `created` so the client
        // can tell whether this was a new message or a deduped retry.
        callback({ ok: true, message, created });
      } catch (error) {
        // Wrap every handler in try/catch so one bad client cannot affect another socket.
        console.log(`message:send error from ${socketId2}:`, error.message);
        const status = error.status || 500;
        callback({
          ok: false,
          error: { code: status, message: error.message || 'Internal server error' },
        });
      }
    });

    // Handles client sync / catch-up requests after reconnect.
    socket.on('sync:request', async (payload, callback) => {
      const { id: socketId3, user: currentUser } = socket;
      try {
        // Reject malformed payloads without crashing the socket or affecting other clients.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new ServiceError(400, 'sync:request requires a JSON payload');
        }

        const { afterSeq, limit } = payload;
        const messages = await syncForUser(currentUser.id, afterSeq, limit);

        // Acknowledge success to the sender with the caught-up messages.
        callback({ ok: true, messages });
      } catch (error) {
        // Wrap every handler in try/catch so one bad client cannot affect another socket.
        console.log(`sync:request error from ${socketId3}:`, error.message);
        const status = error.status || 500;
        callback({
          ok: false,
          error: { code: status, message: error.message || 'Internal server error' },
        });
      }
    });
  });

  return io;
}
