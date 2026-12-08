import { Server } from 'socket.io';
import {
  deleteMessageForUser,
  sendMessage,
  syncDeletionsForUser,
  syncForUser,
  ServiceError,
} from '../services/messageService.js';
import { listForUser } from '../db/groupsRepo.js';
import { verifySocketToken } from '../auth/index.js';
import { messageStored, socketConnected, socketDisconnected } from '../metrics/metrics.js';

// Attaches Socket.IO to the given HTTP server and registers all socket handlers.
// Returns the io instance so callers (e.g. index.js) can keep a reference.
export function attachSocketIo(httpServer, { requireAuth, metrics } = {}) {
  const io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
      credentials: true,
    },
    maxHttpBufferSize: 8 * 1024 * 1024,
    allowEIO3: true,
  });
  const messageEvents = createMessageEvents(io);

  // Socket auth verifier: verifies the JWT from handshake auth and attaches
  // the verified user to the socket. sender_id always comes from the JWT, never
  // from the client payload.
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || token.trim() === '') {
      return next(new Error('Authentication required: provide a token'));
    }
    let user;
    try {
      user = verifySocketToken(token);
    } catch (error) {
      return next(new Error('Invalid or expired token'));
    }
    socket.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const { id: socketId, user } = socket;
    console.log(`socket connected: ${socketId} user=${user.id}`);

    // Track connection for metrics.
    socketConnected(user);

    // Put this socket in the user's personal room so we can push messages to them directly.
    socket.join(`user:${user.id}`);

    // Join group rooms for every group this user is a member of, so group
    // messages can be broadcast to all members' sockets.
    try {
      const groups = listForUser(user.id);
      for (const group of groups) {
        socket.join(`group:${group.id}`);
        console.log(`socket joined group room: group=${group.id} socket=${socketId}`);
      }
    } catch (error) {
      console.log(`group room join error for socket=${socketId}:`, error.message);
    }

    // Log every disconnection so we can confirm each socket is handled independently.
    socket.on('disconnect', (reason) => {
      console.log(`socket disconnected: ${socketId} user=${user.id} reason=${reason}`);
      socketDisconnected(user);
    });

    // Handles client-sent messages.
    socket.on('message:send', async (payload, callback) => {
      const { id: socketId2, user: currentUser } = socket;
      try {
        // Reject malformed payloads without crashing the socket or affecting other clients.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new ServiceError(400, 'message:send requires a JSON payload');
        }

        const { uuid, recipient_id, group_id, body, sent_at, attachment, poll } = payload;
        const result = await sendMessage(currentUser.id, {
          uuid,
          recipient_id,
          group_id,
          body,
          sent_at,
          attachment,
          poll,
        });

        const { message, created } = result;

        // Track stored message for metrics (only new messages, not deduped retries).
        if (created) {
          messageStored('socket');
        }

        // Only push live delivery when this is a brand-new message.
        // Retries with an existing uuid must not rebroadcast to other clients.
        if (created) {
          const rooms = [];

          if (message.group_id) {
            rooms.push(`group:${message.group_id}`);
          } else if (message.recipient_id) {
            rooms.push(`user:${message.recipient_id}`);
            rooms.push(`user:${currentUser.id}`);
          }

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

    socket.on('message:delete', async (payload, callback) => {
      try {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new ServiceError(400, 'message:delete requires a JSON payload');
        }
        const message = await deleteMessageForUser(user.id, payload.seq);
        messageEvents.notifyMessageDeleted(message);
        callback({ ok: true, message });
      } catch (error) {
        callback({
          ok: false,
          error: {
            code: error.status || 500,
            message: error.message || 'Internal server error',
          },
        });
      }
    });

    socket.on('sync:deletions', async (payload, callback) => {
      try {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new ServiceError(400, 'sync:deletions requires a JSON payload');
        }
        const result = await syncDeletionsForUser(user.id, payload.afterId, payload.limit);
        callback({ ok: true, ...result });
      } catch (error) {
        callback({
          ok: false,
          error: {
            code: error.status || 500,
            message: error.message || 'Internal server error',
          },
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

export function createMessageEvents(io) {
  if (typeof io?.to !== 'function') {
    throw new TypeError('A Socket.IO server instance is required');
  }

  return {
    notifyMessageCreated(message) {
      if (!message || !Number.isSafeInteger(message.seq)) {
        throw new TypeError('A valid created message is required');
      }
      const rooms = message.group_id
        ? [`group:${message.group_id}`]
        : [`user:${message.sender_id}`, `user:${message.recipient_id}`];
      for (const room of new Set(rooms)) {
        io.to(room).emit('message:new', { message });
      }
    },
    notifyMessageDeleted(message) {
      if (!message || !Number.isSafeInteger(message.seq)) {
        throw new TypeError('A valid deleted message is required');
      }
      const rooms = message.group_id
        ? [`group:${message.group_id}`]
        : [`user:${message.sender_id}`, `user:${message.recipient_id}`];
      for (const room of new Set(rooms)) {
        io.to(room).emit('message:deleted', { message });
      }
    },
    notifyMessageUpdated(message) {
      if (!message || !Number.isSafeInteger(message.seq)) {
        throw new TypeError('A valid updated message is required');
      }
      const rooms = message.group_id
        ? [`group:${message.group_id}`]
        : [`user:${message.sender_id}`, `user:${message.recipient_id}`];
      for (const room of new Set(rooms)) {
        io.to(room).emit('message:updated', { message });
      }
    },
  };
}


export function createGroupEvents(io) {
  if (typeof io?.in !== 'function' || typeof io?.to !== 'function') {
    throw new TypeError('A Socket.IO server instance is required');
  }

  return {
    async notifyGroupCreated(group) {
      if (
        !group
        || !Number.isSafeInteger(group.id)
        || !Array.isArray(group.members)
      ) {
        throw new TypeError('A valid group with members is required');
      }

      const groupRoom = `group:${group.id}`;

      await Promise.all(group.members.map((member) => {
        const userRoom = `user:${member.id}`;
        return io.in(userRoom).socketsJoin(groupRoom);
      }));

      for (const member of group.members) {
        io.to(`user:${member.id}`).emit('group:created', { group });
      }
    },
  };
}