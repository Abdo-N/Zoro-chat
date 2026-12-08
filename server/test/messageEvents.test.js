import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageEvents } from '../src/sockets/index.js';

test('created direct messages are emitted once to sender and recipient rooms', () => {
  const emissions = [];
  const io = {
    to(room) {
      return {
        emit(event, payload) {
          emissions.push({ room, event, payload });
        },
      };
    },
  };
  const events = createMessageEvents(io);
  const message = {
    seq: 4,
    uuid: 'direct-message',
    sender_id: 1,
    recipient_id: 2,
    group_id: null,
  };

  events.notifyMessageCreated(message);

  assert.deepEqual(emissions, [
    { room: 'user:1', event: 'message:new', payload: { message } },
    { room: 'user:2', event: 'message:new', payload: { message } },
  ]);
});

test('created group messages are emitted once to the group room', () => {
  const emissions = [];
  const io = {
    to(room) {
      return {
        emit(event, payload) {
          emissions.push({ room, event, payload });
        },
      };
    },
  };
  const events = createMessageEvents(io);
  const message = {
    seq: 5,
    uuid: 'group-message',
    sender_id: 1,
    recipient_id: null,
    group_id: 8,
  };

  events.notifyMessageCreated(message);

  assert.deepEqual(emissions, [
    { room: 'group:8', event: 'message:new', payload: { message } },
  ]);
});
