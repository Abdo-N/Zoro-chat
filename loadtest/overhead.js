// Measures REST message and idle-poll JSON body bytes from a client on the test network.
// Run from a second device connected to the same hotspot as the server.

import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toCsv } from './common.js';

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

const baseUrl = new URL(process.env.BASE_URL || 'http://localhost:3000');
if (!['http:', 'https:'].includes(baseUrl.protocol)) {
  throw new Error('BASE_URL must use HTTP or HTTPS');
}

const username = process.env.SENDER_USERNAME;
const password = process.env.SENDER_PASSWORD;
const recipientId = positiveInteger(process.env.RECIPIENT_ID, undefined, 'RECIPIENT_ID');
const messageCount = positiveInteger(process.env.MESSAGE_COUNT, 20, 'MESSAGE_COUNT');
const idleSeconds = positiveInteger(process.env.IDLE_SECONDS, 60, 'IDLE_SECONDS');
const pollIntervalMs = positiveInteger(process.env.POLL_INTERVAL_MS, 1000, 'POLL_INTERVAL_MS');
const outputFile = path.resolve(
  process.env.RESULTS_FILE
    || fileURLToPath(new URL('./results/rest-overhead.csv', import.meta.url)),
);

if (typeof username !== 'string' || username.length === 0
    || typeof password !== 'string' || password.length === 0) {
  throw new Error('Set SENDER_USERNAME and SENDER_PASSWORD for a test account');
}

const apiOrigin = baseUrl.origin;
const byteTotals = {
  messageRequest: 0,
  messageResponse: 0,
  idleResponse: 0,
  idleRequests: 0,
};

async function request(pathname, { method = 'GET', token, body } = {}) {
  const serializedBody = body === undefined ? undefined : JSON.stringify(body);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (serializedBody !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(new URL(`/api${pathname}`, apiOrigin), {
    method,
    headers,
    body: serializedBody,
  });
  const responseBody = Buffer.from(await response.arrayBuffer());
  let payload;
  try {
    payload = JSON.parse(responseBody.toString('utf8'));
  } catch (error) {
    throw new Error(`API returned invalid JSON (${response.status})`, { cause: error });
  }

  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : `API request failed with status ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return {
    payload,
    requestBodyBytes: serializedBody === undefined ? 0 : Buffer.byteLength(serializedBody),
    responseBodyBytes: responseBody.length,
  };
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const login = await request('/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  const token = login.payload?.token;
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('Login response did not contain a token');
  }

  let latestSeq = 0;
  for (let index = 0; index < messageCount; index += 1) {
    const result = await request('/messages', {
      method: 'POST',
      token,
      body: {
        uuid: randomUUID(),
        recipient_id: recipientId,
        group_id: null,
        body: `REST overhead sample ${index + 1}`,
        sent_at: new Date().toISOString(),
      },
    });
    const message = result.payload?.message;
    if (!Number.isSafeInteger(message?.seq) || message.seq < 1) {
      throw new Error('Message response did not contain a valid sequence number');
    }
    latestSeq = Math.max(latestSeq, message.seq);
    byteTotals.messageRequest += result.requestBodyBytes;
    byteTotals.messageResponse += result.responseBodyBytes;
  }

  const idleStart = Date.now();
  const idleDeadline = idleStart + idleSeconds * 1000;
  while (Date.now() < idleDeadline) {
    const poll = await request(`/messages?after=${latestSeq}&limit=100`, { token });
    const incoming = poll.payload?.messages;
    if (!Array.isArray(incoming)) {
      throw new Error('Message sync response did not contain a message list');
    }
    for (const message of incoming) {
      if (Number.isSafeInteger(message?.seq)) latestSeq = Math.max(latestSeq, message.seq);
    }
    byteTotals.idleResponse += poll.responseBodyBytes;
    byteTotals.idleRequests += 1;
    await sleep(Math.max(0, pollIntervalMs - (Date.now() - idleStart) % pollIntervalMs));
  }

  const actualIdleMs = Date.now() - idleStart;
  const totalMessageBytes = byteTotals.messageRequest + byteTotals.messageResponse;
  const row = {
    measured_at: new Date().toISOString(),
    server: apiOrigin,
    messages: messageCount,
    message_request_body_bytes: byteTotals.messageRequest,
    message_response_body_bytes: byteTotals.messageResponse,
    average_message_body_bytes: Number((totalMessageBytes / messageCount).toFixed(2)),
    idle_seconds: Number((actualIdleMs / 1000).toFixed(2)),
    poll_interval_ms: pollIntervalMs,
    idle_poll_requests: byteTotals.idleRequests,
    idle_response_body_bytes: byteTotals.idleResponse,
    idle_response_body_bytes_per_minute: Math.round(
      byteTotals.idleResponse * 60000 / actualIdleMs,
    ),
  };

  mkdirSync(path.dirname(outputFile), { recursive: true });
  const csv = toCsv([row]);
  const exists = existsSync(outputFile);
  appendFileSync(outputFile, exists ? csv.slice(csv.indexOf('\n') + 1) : csv);

  console.table([row]);
  console.log(`Saved results to ${outputFile}`);
  console.log('Counts JSON body bytes only; HTTP headers and TCP/IP overhead are excluded.');
}

main().catch((error) => {
  console.error(`REST overhead measurement failed: ${error.message}`);
  process.exitCode = 1;
});