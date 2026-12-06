// store.jsx: app state container. Holds current user, messages, connection
// status, and selected conversation. Screens subscribe via subscribe().
import { createSocketTransport } from '../api/socketTransport.js';
import { add as outboxAdd, remove as outboxRemove, all as outboxAll } from '../api/outbox.js';

const transport = createSocketTransport({
  outbox: { all: outboxAll, remove: outboxRemove },
});

let state = {
  user: null,
  messages: [],
  status: 'offline',
  selectedConversation: null, // { type: 'user' | 'group', id }
  lastSeq: 0,
};

const listeners = new Set();

export function getState() {
  return state;
}

export function setState(next) {
  state = { ...state, ...next };
  for (const listener of listeners) listener(state);
}

export function subscribe(listener) {
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

// Conversation key for grouping messages: direct => `user:<id>`, group => `group:<id>`.
function conversationKey(message) {
  if (message.group_id) return `group:${message.group_id}`;
  return `user:${message.recipient_id ?? message.sender_id}`;
}

// Filter messages for the currently selected conversation.
export function messagesForConversation(conversation) {
  if (!conversation) return [];
  const key = conversation.type === 'group' ? `group:${conversation.id}` : `user:${conversation.id}`;
  return state.messages.filter((m) => conversationKey(m) === key).sort((a, b) => a.seq - b.seq);
}

export async function login(username, password) {
  // Stub login: server auth accepts any non-empty token. Store user info locally.
  // Real flow hits POST /api/auth/login and stores the JWT.
  const user = { id: 1, username };
  setState({ user });
  await transport.connect('stub-token');
}

export async function logout() {
  transport.disconnect();
  setState({ user: null, messages: [], status: 'offline', selectedConversation: null, lastSeq: 0 });
}

export function selectConversation(conversation) {
  setState({ selectedConversation: conversation });
}

// Send a message through the active transport, then optimistically add it to state.
export async function sendMessage(message) {
  const sent = await transport.send(message);
  addMessage(sent);
  return sent;
}

// Add a message to state (from send, live push, or sync).
export function addMessage(message) {
  if (!message || !message.uuid) return;
  if (state.messages.some((m) => m.uuid === message.uuid)) return;
  const next = [...state.messages, message].sort((a, b) => a.seq - b.seq);
  const lastSeq = Math.max(state.lastSeq, message.seq || 0);
  setState({ messages: next, lastSeq });
}

// Sync / catch-up from the server.
export async function sync(afterSeq = state.lastSeq) {
  const messages = await transport.sync(afterSeq);
  for (const message of messages) addMessage(message);
  return messages;
}

// Wire transport events to state updates.
transport.onMessage((message) => {
  addMessage(message);
});

transport.onStatus((status) => {
  setState({ status });
});

transport.onError((error) => {
  console.error('transport error:', error);
});

export { transport };
