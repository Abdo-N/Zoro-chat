// store.jsx: client-side state for the real-time core slice.
// Holds the current user, all messages, connection status, selected
// conversation, and lastSeq. Every screen subscribes via subscribe().
// This is Abdo's slice: addMessage() dedupes by uuid and sorts by seq,
// so no message is ever shown twice and order is deterministic.
import { createSocketTransport } from '../api/socketTransport.js';
import { createRestTransport } from '../api/restTransport.js';
import { createTransportManager } from '../api/transportManager.js';
import { upsertMessage } from './messageList.js';
import { add as outboxAdd, remove as outboxRemove, all as outboxAll } from '../api/outbox.js';
import {
  readProtocolPreference,
  saveProtocolPreference,
} from '../api/protocolPreference.js';
import {
  clearedThroughFor,
  conversationKeyForMessage,
  conversationKeyForTarget,
  readThroughFor,
  saveClearedThrough,
  saveReadThrough,
} from './conversation.js';

// REST base origin: same origin in dev (Vite), so auth calls go to the
// same laptop server that serves the socket.io endpoint on port 3000.
const API_BASE = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';

let state = {
  user: null,
  messages: [],
  status: 'offline',
  protocol: 'socket.io',
  selectedConversation: null, // { type: 'user' | 'group', id }
  lastSeq: 0,
  token: null,
};

const listeners = new Set();
const outbox = { add: outboxAdd, all: outboxAll, remove: outboxRemove };
const socketTransport = createSocketTransport({ outbox });
const restTransport = createRestTransport({
  outbox,
  getLastSeq: () => state.lastSeq,
  getUserId: () => state.user?.id,
});
export const transport = createTransportManager({ socketTransport, restTransport });

function getSavedProtocol() {
  if (typeof window === 'undefined') return 'socket';
  try {
    return readProtocolPreference(window.localStorage);
  } catch (error) {
    console.error('Could not read the saved transport protocol:', error);
    return 'socket';
  }
}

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

// Conversation key groups messages by their target: direct messages use the
// peer's id, group messages use the group id. This is how ChatScreen knows
// which messages belong to the open conversation.
// Return messages for the open conversation, newest last (ascending seq).
export function messagesForConversation(conversation) {
  const key = conversationKeyForTarget(conversation);
  if (!key) return [];
  const clearedThrough = typeof window === 'undefined'
    ? 0
    : clearedThroughFor(window.localStorage, state.user?.id, key);
  return state.messages
    .filter((message) => (
      conversationKeyForMessage(message, state.user?.id) === key
      && (message.seq ?? 0) > clearedThrough
    ))
    .sort((a, b) => a.seq - b.seq);
}

async function apiRequest(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Server returned status ${response.status}`);
  }
  if (!response.ok) {
    const err = new Error(payload?.error || `Request failed with status ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return payload;
}

// Client-side wrapper for the server auth endpoints (Sameh's slice). The
// store only calls them; it does not implement them.
export async function register(username, password) {
  const result = await apiRequest('/auth/register', {
    method: 'POST',
    body: { username, password },
  });
  return result;
}


export async function listUsers() {
  const result = await apiRequest('/users');
  return result.users;
}

export async function listGroups() {
  const result = await apiRequest('/groups');
  return result.groups;
}

export async function createGroup(name, memberIds) {
  const result = await apiRequest('/groups', {
    method: 'POST',
    body: { name, member_ids: memberIds },
  });
  return result.group;
}


export async function login(username, password) {
  const result = await apiRequest('/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  const token = result.token;
  const user = result.user;

  // The server verifies the JWT and derives sender_id from it, regardless of transport.
  setState({ user, token, status: 'online' });
  await connectTransport(token);
}

export async function logout() {
  transport.disconnect();
  setState({ user: null, messages: [], status: 'offline', selectedConversation: null, lastSeq: 0, token: null });
}

export function selectConversation(conversation) {
  const userId = state.user?.id;
  const conversationKey = conversationKeyForTarget(conversation);
  if (userId && conversationKey && typeof window !== 'undefined') {
    const latestSeq = state.messages.reduce((latest, message) => (
      conversationKeyForMessage(message, userId) === conversationKey
        ? Math.max(latest, message.seq ?? 0)
        : latest
    ), 0);
    if (latestSeq > 0) {
      saveReadThrough(window.localStorage, userId, conversationKey, latestSeq);
    }
  }
  setState({ selectedConversation: conversation });
}

export function onGroupCreated(callback) {
  return transport.onGroupCreated(callback);
}

export async function connectTransport(token) {
  const protocol = getSavedProtocol() === 'rest' ? 'REST' : 'socket.io';
  await transport.selectProtocol(protocol);
  setState({ protocol });
  return transport.connect(token);
}

export async function selectTransportProtocol(protocol) {
  const preference = protocol === 'REST'
    ? 'rest'
    : protocol === 'socket.io'
      ? 'socket'
      : null;
  if (!preference) throw new RangeError(`Unsupported transport protocol: ${protocol}`);
  if (typeof window !== 'undefined') {
    saveProtocolPreference(preference, window.localStorage);
  }

  const switching = transport.selectProtocol(protocol);
  setState({ protocol: transport.protocol });
  await switching;
}

export function clearConversationForCurrentDevice(conversation) {
  const userId = state.user?.id;
  const key = conversationKeyForTarget(conversation);
  if (!userId || !key || typeof window === 'undefined') {
    throw new Error('You must be signed in to clear a conversation');
  }

  saveClearedThrough(window.localStorage, userId, key, state.lastSeq);
  setState({
    messages: state.messages.filter((message) => (
      conversationKeyForMessage(message, userId) !== key
    )),
  });
}

// Queue before sending so either transport can retry with the same UUID.
export async function sendMessage(message) {
  outboxAdd(message);
  const sent = await transport.send(message);
  outboxRemove(message.uuid);
  addMessage(sent);
  return sent;
}

export async function deleteMessageForEveryone(seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new TypeError('A saved message sequence is required');
  }
  const result = await apiRequest(`/messages/${seq}`, { method: 'DELETE' });
  if (!result?.message || result.message.seq !== seq || !result.message.deleted) {
    throw new Error('Server returned an invalid message deletion response');
  }
  addMessage(result.message);
  return result.message;
}

// Add a message to state from any source: send, live push, or sync.
// Ignores messages whose uuid we already have (dedupe across protocols and
// retries), sorts by seq (the only ordering key), and bumps lastSeq.
export function addMessage(message) {
  const userId = state.user?.id;
  const selectedKey = conversationKeyForTarget(state.selectedConversation);
  if (
    userId
    && selectedKey
    && Number.isSafeInteger(message?.seq)
    && conversationKeyForMessage(message, userId) === selectedKey
    && typeof window !== 'undefined'
  ) {
    saveReadThrough(window.localStorage, userId, selectedKey, message.seq);
  }

  const next = upsertMessage(state.messages, message);
  if (next === state.messages) return;
  const lastSeq = Math.max(state.lastSeq, message.seq || 0);
  setState({ messages: next, lastSeq });
}

// Catch-up after (re)connect: fetch everything after lastSeq and fold it in.
// Live pushes arriving during sync are safe because addMessage dedupes by uuid.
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

// Reliability: when the socket comes back online, resend every message still
// sitting in the outbox (same uuids, so the server dedupes), then clear each
// one once the ack arrives. If a resend fails we leave it in the outbox so
// the next reconnect retries it — this is the no-loss guarantee.
let outboxResending = false;
transport.onStatus((status) => {
  if (status === 'online' && !outboxResending) {
    outboxResending = true;
    const queued = outboxAll();
    for (const message of queued) {
      transport
        .send(message)
        .then((sent) => {
          outboxRemove(message.uuid);
          addMessage(sent);
        })
        .catch((error) => {
          // Keep it queued; next time we go online we try again.
          console.error('outbox resend failed:', error.message);
        });
    }
    outboxResending = false;
  }
});
