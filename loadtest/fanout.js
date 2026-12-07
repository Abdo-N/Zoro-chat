// Run from the repository root with: node loadtest/fanout.js

import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { round, summarize, toCsv } from './common.js';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const loadSocketIoClient = createRequire(
  new URL('../server/package.json', import.meta.url),
);
const { io } = loadSocketIoClient('socket.io-client');

const clientCount = readPositiveInteger('FANOUT_CLIENTS', 10, 100);
const messageCount = readPositiveInteger('FANOUT_MESSAGES', 50, 1000);
const deliveryTimeoutMs = 10_000;

if (clientCount < 2) {
  throw new Error('FANOUT_CLIENTS must be at least 2');
}

function readPositiveInteger(name, fallback, maximum) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`);
  }
  return value;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findFreePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });

  const { port } = probe.address();
  await new Promise((resolve, reject) => {
    probe.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForServer(child, baseUrl) {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited with code ${child.exitCode}`);
    }

    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // The server may not be listening yet; retry until the startup deadline.
    }

    await delay(200);
  }

  throw new Error('Test server did not become ready within 15 seconds');
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  await new Promise((resolve) => {
    let timer;
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    timer = setTimeout(() => child.kill(), 3000);
    child.kill();
  });
}

async function apiRequest(baseUrl, endpoint, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${baseUrl}/api${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`API returned status ${response.status}`);
  }

  if (!response.ok) {
    throw new Error(payload.error || `API returned status ${response.status}`);
  }
  return payload;
}

async function registerUsers(baseUrl) {
  const suffix = Date.now().toString(36).slice(-8);
  const accounts = [];

  for (let index = 0; index < clientCount; index += 1) {
    const result = await apiRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: {
        username: `ft${suffix}_${index}`,
        password: 'fanout-test-password',
      },
    });
    accounts.push(result);
  }

  return accounts;
}

function connectUser(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      timeout: deliveryTimeoutMs,
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connection timed out'));
    }, deliveryTimeoutMs);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });

    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(new Error(`Socket connection failed: ${error.message}`));
    });
  });
}

function emitWithAck(socket, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for message acknowledgement')),
      deliveryTimeoutMs,
    );

    socket.emit('message:send', payload, (ack) => {
      clearTimeout(timer);
      if (!ack?.ok) {
        reject(new Error(ack?.error?.message || 'Message send failed'));
      } else if (ack.created !== true) {
        reject(new Error('Expected the server to create a new message'));
      } else {
        resolve(ack);
      }
    });
  });
}

async function run() {
  const temporaryDirectory = mkdtempSync(
    path.join(tmpdir(), 'messaging-fanout-'),
  );
  const databasePath = path.join(temporaryDirectory, 'fanout.db');
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  const sockets = [];
  const deliveries = new Map();

  try {
    server = spawn(
      process.execPath,
      [path.join(projectRoot, 'server', 'src', 'index.js')],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: String(port),
          JWT_SECRET: randomBytes(32).toString('hex'),
          DB_PATH: databasePath,
        },
        stdio: 'inherit',
      },
    );

    await waitForServer(server, baseUrl);

    const accounts = await registerUsers(baseUrl);
    const groupResult = await apiRequest(baseUrl, '/groups', {
      method: 'POST',
      token: accounts[0].token,
      body: {
        name: `Fan-out ${Date.now()}`,
        member_ids: accounts.slice(1).map(({ user }) => user.id),
      },
    });
    const groupId = groupResult.group.id;

    for (const account of accounts) {
      sockets.push(await connectUser(baseUrl, account.token));
    }

    sockets.forEach((socket, socketIndex) => {
      socket.on('message:new', (event) => {
        const message = event?.message;
        if (!message || message.group_id !== groupId) return;

        const delivery = deliveries.get(message.uuid);
        if (!delivery) return;

        const previousCount = delivery.receiveCounts.get(socketIndex) || 0;
        delivery.receiveCounts.set(socketIndex, previousCount + 1);
        delivery.recipients.add(socketIndex);

        if (!delivery.resolved && delivery.recipients.size === clientCount) {
          delivery.resolved = true;
          clearTimeout(delivery.timer);
          delivery.resolve(performance.now() - delivery.startedAt);
        }
      });
    });

    const samples = [];

    for (let index = 0; index < messageCount; index += 1) {
      const uuid = randomUUID();
      const startedAt = performance.now();

      let resolveDelivery;
      let rejectDelivery;
      const deliveryPromise = new Promise((resolve, reject) => {
        resolveDelivery = resolve;
        rejectDelivery = reject;
      });

      const delivery = {
        startedAt,
        recipients: new Set(),
        receiveCounts: new Map(),
        resolved: false,
        resolve: resolveDelivery,
        reject: rejectDelivery,
        timer: null,
      };

      delivery.timer = setTimeout(() => {
        delivery.reject(
          new Error(
            `Message ${index + 1} reached ${delivery.recipients.size}/${clientCount} clients`,
          ),
        );
      }, deliveryTimeoutMs);
      deliveries.set(uuid, delivery);

      const payload = {
        uuid,
        recipient_id: null,
        group_id: groupId,
        body: `Fan-out test message ${index + 1}`,
        sent_at: new Date().toISOString(),
      };

      const [ack, latencyMs] = await Promise.all([
        emitWithAck(sockets[0], payload),
        deliveryPromise,
      ]);

      samples.push({
        message: index + 1,
        latencyMs,
        created: ack.created,
      });
    }

    await delay(100);

    const observedDeliveries = [...deliveries.values()].reduce(
      (total, delivery) => total
        + [...delivery.receiveCounts.values()].reduce(
          (sum, count) => sum + count,
          0,
        ),
      0,
    );
    const uniqueDeliveries = [...deliveries.values()].reduce(
      (total, delivery) => total + delivery.recipients.size,
      0,
    );
    const duplicates = observedDeliveries - uniqueDeliveries;
    const latency = summarize(samples.map((sample) => sample.latencyMs));

    const summary = {
      clients: clientCount,
      messages: messageCount,
      expected_deliveries: clientCount * messageCount,
      observed_deliveries: observedDeliveries,
      duplicate_deliveries: duplicates,
      mean_ms: round(latency.mean, 3),
      p50_ms: round(latency.p50, 3),
      p95_ms: round(latency.p95, 3),
      p99_ms: round(latency.p99, 3),
      max_ms: round(latency.max, 3),
    };

    const resultsDirectory = path.join(projectRoot, 'loadtest', 'results');
    mkdirSync(resultsDirectory, { recursive: true });
    writeFileSync(
      path.join(resultsDirectory, 'fanout.csv'),
      toCsv([summary]),
      'utf8',
    );

    console.table([summary]);
    console.log('Saved loadtest/results/fanout.csv');

    if (observedDeliveries !== clientCount * messageCount || duplicates > 0) {
      throw new Error('Fan-out check failed: missing or duplicate deliveries');
    }
  } finally {
    for (const delivery of deliveries.values()) {
      clearTimeout(delivery.timer);
    }
    for (const socket of sockets) {
      socket.disconnect();
    }
    await stopServer(server);
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error('Fan-out test failed:', error.message);
  process.exitCode = 1;
});