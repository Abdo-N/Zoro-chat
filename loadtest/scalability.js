// Scalability benchmark: simulated clients send one direct message per second.
// Run from the repository root with the app server already running:
//   node loadtest/scalability.js
// Defaults follow the team contract: 5/10/25/50/100 clients, both protocols,
// 30 seconds per run, repeated three times. Env vars allow short smoke tests.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { mean, percentile, round, toCsv } from './common.js';

const requireFromClient = createRequire(new URL('../client/package.json', import.meta.url));
const { io } = requireFromClient('socket.io-client');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const SIZES = parsePositiveIntegers(process.env.CLIENT_COUNTS || '5,10,25,50,100', 'CLIENT_COUNTS');
const DURATION_SECONDS = parsePositiveInteger(process.env.DURATION_SECONDS || '30', 'DURATION_SECONDS');
const REPEATS = parsePositiveInteger(process.env.REPEATS || '3', 'REPEATS');
const SEND_INTERVAL_MS = 1000;
const REST_POLL_INTERVAL_MS = 1000;
const ACK_TIMEOUT_MS = 3000;
const DRAIN_MS = ACK_TIMEOUT_MS + REST_POLL_INTERVAL_MS + 500;
const RUN_ID = process.env.RUN_ID || randomBytes(3).toString('hex');
const RESULTS_PATH = resolve(
  process.env.RESULTS_FILE || `loadtest/results/scalability-${RUN_ID}.csv`,
);

function parsePositiveInteger(value, name) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function parsePositiveIntegers(value, name) {
  const parsed = value.split(',').map((part) => parsePositiveInteger(part.trim(), name));
  if (new Set(parsed).size !== parsed.length) {
    throw new Error(`${name} must not contain duplicates`);
  }
  return parsed;
}

function apiUrl(path) {
  return new URL(path, BASE_URL).toString();
}

async function request(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(apiUrl(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${method} ${path} returned non-JSON status ${response.status}`);
  }
  return { response, payload };
}

async function ensureUser(username) {
  const password = 'scalability-test-password';
  let { response, payload } = await request('/api/auth/register', {
    method: 'POST',
    body: { username, password },
  });

  if (response.status === 409) {
    ({ response, payload } = await request('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    }));
  }

  if (!response.ok || !payload.user?.id || !payload.token) {
    throw new Error(`Could not prepare load-test user ${username}: ${payload.error || response.status}`);
  }

  return { id: payload.user.id, username, token: payload.token };
}

async function prepareUsers(protocol, count, size) {
  const shortProtocol = protocol === 'socket.io' ? 's' : 'r';
  const users = [];
  for (let index = 0; index < count; index += 1) {
    const username = `s${RUN_ID}${shortProtocol}${String(size).padStart(3, '0')}${String(index).padStart(3, '0')}`;
    if (username.length > 20) throw new Error('Generated load-test username exceeds 20 characters');
    users.push(await ensureUser(username));
  }
  return users;
}

function serverCpuSampler(port) {
  if (process.platform !== 'linux') {
    throw new Error('Server CPU sampling currently requires Linux /proc and ss tools');
  }

  const pid = process.env.SERVER_PID
    ? Number(process.env.SERVER_PID)
    : findListeningPid(port);
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new Error(`Could not find the server PID on port ${port}; set SERVER_PID explicitly`);
  }

  const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
  if (!Number.isFinite(ticksPerSecond) || ticksPerSecond <= 0) {
    throw new Error('Could not determine Linux clock ticks per second');
  }

  function cpuTicks() {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen < 0) throw new Error(`Could not read CPU stats for server PID ${pid}`);
    const fields = stat.slice(closeParen + 1).trim().split(/\s+/);
    return Number(fields[11]) + Number(fields[12]);
  }

  let startingTicks;
  let startingTime;
  return {
    start() {
      startingTicks = cpuTicks();
      startingTime = performance.now();
    },
    stop() {
      const elapsedSeconds = (performance.now() - startingTime) / 1000;
      const consumedSeconds = (cpuTicks() - startingTicks) / ticksPerSecond;
      return round((consumedSeconds / elapsedSeconds) * 100);
    },
  };
}

function findListeningPid(port) {
  const output = execFileSync('ss', ['-H', '-ltnp'], { encoding: 'utf8' });
  for (const line of output.split('\n')) {
    const localAddress = line.trim().split(/\s+/)[3];
    if (!localAddress?.endsWith(`:${port}`)) continue;
    const match = line.match(/pid=(\d+)/);
    if (match) return Number(match[1]);
  }
  return null;
}

function connectSocket(user) {
  return new Promise((resolveConnect, rejectConnect) => {
    const socket = io(BASE_URL, {
      auth: { token: user.token },
      transports: ['websocket', 'polling'],
      timeout: 10_000,
      reconnection: false,
    });
    const timeout = setTimeout(() => {
      socket.disconnect();
      rejectConnect(new Error(`Socket connection timed out for ${user.username}`));
    }, 12_000);
    socket.once('connect', () => {
      clearTimeout(timeout);
      resolveConnect(socket);
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timeout);
      socket.disconnect();
      rejectConnect(new Error(`Socket connection failed for ${user.username}: ${error.message}`));
    });
  });
}

function sleep(milliseconds) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

function addArrival(state, message, userId) {
  const sentAt = state.sentAtByUuid.get(message.uuid);
  if (
    sentAt === undefined
    || state.sentToByUuid.get(message.uuid) !== userId
  ) return;
  if (state.receivedUuids.has(message.uuid)) {
    state.duplicates += 1;
    return;
  }
  state.receivedUuids.add(message.uuid);
  state.latencies.push(performance.now() - sentAt);
}

function newRunState() {
  return {
    sent: 0,
    errors: 0,
    duplicates: 0,
    sentAtByUuid: new Map(),
    sentToByUuid: new Map(),
    receivedUuids: new Set(),
    latencies: [],
  };
}

function summarizeRun(protocol, size, run, state, serverCpuPercent) {
  const summary = state.latencies;
  return {
    protocol,
    clients: size,
    run,
    sent: state.sent,
    received: state.receivedUuids.size,
    lost: Math.max(0, state.sent - state.receivedUuids.size),
    errors: state.errors,
    duplicates: state.duplicates,
    mean_latency_ms: round(mean(summary)),
    p95_latency_ms: round(percentile(summary, 95)),
    server_cpu_percent: serverCpuPercent,
  };
}

function scheduleSends(clients, durationMs, sendOne, state) {
  const timers = new Set();
  const start = performance.now();
  const deadline = start + durationMs;
  const sendsPerClient = durationMs / SEND_INTERVAL_MS;

  for (const [index, client] of clients.entries()) {
    let tick = 0;
    const sendTick = () => {
      if (tick >= sendsPerClient || performance.now() >= deadline) return;
      const target = clients[(index + 1) % clients.length];
      const uuid = randomUUID();
      state.sent += 1;
      state.sentAtByUuid.set(uuid, performance.now());
      state.sentToByUuid.set(uuid, target.user.id);
      Promise.resolve(sendOne(client, target, uuid)).catch(() => {
        state.errors += 1;
      });

      tick += 1;
      const delay = Math.max(0, start + tick * SEND_INTERVAL_MS - performance.now());
      const timer = setTimeout(() => {
        timers.delete(timer);
        sendTick();
      }, delay);
      timers.add(timer);
    };
    sendTick();
  }

  return {
    deadline,
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

async function runSocketScenario(users, size, run, port) {
  const state = newRunState();
  const clients = await Promise.all(users.map(async (user) => ({
    user,
    socket: await connectSocket(user),
  })));
  clients.forEach(({ user, socket }) => {
    socket.on('message:new', ({ message }) => {
      if (message) addArrival(state, message, user.id);
    });
  });

  const cpu = serverCpuSampler(port);
  cpu.start();
  const schedule = scheduleSends(clients, DURATION_SECONDS * 1000, (client, target, uuid) => (
    new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => rejectSend(new Error('Socket ack timed out')), ACK_TIMEOUT_MS);
      client.socket.emit('message:send', {
        uuid,
        recipient_id: target.user.id,
        group_id: null,
        body: `scale-${run}-${uuid}`,
        sent_at: new Date().toISOString(),
      }, (ack) => {
        clearTimeout(timer);
        if (ack?.ok) resolveSend();
        else rejectSend(new Error(ack?.error?.message || 'Socket send failed'));
      });
    })
  ), state);

  await sleep(DURATION_SECONDS * 1000 + DRAIN_MS);
  schedule.stop();
  const serverCpuPercent = cpu.stop();
  clients.forEach(({ socket }) => socket.disconnect());
  return summarizeRun('socket.io', size, run, state, serverCpuPercent);
}

async function runRestScenario(users, size, run, port) {
  const state = newRunState();
  const clients = users.map((user) => ({ user, lastSeq: 0, polling: false }));
  let accepting = true;
  let drainEndsAt = Number.POSITIVE_INFINITY;
  const pollTimers = new Set();
  const requests = new Set();
  const cpu = serverCpuSampler(port);

  const pollClient = (client) => {
    if (!accepting || client.polling || performance.now() > drainEndsAt) return;
    client.polling = true;
    const operation = request(`/api/messages?after=${client.lastSeq}&limit=100`, {
      token: client.user.token,
    })
      .then(({ response, payload }) => {
        if (!response.ok || !Array.isArray(payload.messages)) {
          throw new Error(payload.error || `REST poll failed: ${response.status}`);
        }
        for (const message of payload.messages) {
          client.lastSeq = Math.max(client.lastSeq, message.seq);
          addArrival(state, message, client.user.id);
        }
      })
      .catch(() => {
        state.errors += 1;
      })
      .finally(() => {
        client.polling = false;
        requests.delete(operation);
        if (accepting && performance.now() <= drainEndsAt) {
          const timer = setTimeout(() => {
            pollTimers.delete(timer);
            pollClient(client);
          }, REST_POLL_INTERVAL_MS);
          pollTimers.add(timer);
        }
      });
    requests.add(operation);
  };

  cpu.start();
  clients.forEach(pollClient);
  const schedule = scheduleSends(clients, DURATION_SECONDS * 1000, (client, target, uuid) => {
    const operation = request('/api/messages', {
      method: 'POST',
      token: client.user.token,
      body: {
        uuid,
        recipient_id: target.user.id,
        group_id: null,
        body: `scale-${run}-${uuid}`,
        sent_at: new Date().toISOString(),
      },
    }).then(({ response, payload }) => {
      if (!response.ok || payload.message?.uuid !== uuid) {
        throw new Error(payload.error || `REST send failed: ${response.status}`);
      }
    });
    requests.add(operation);
    operation.finally(() => requests.delete(operation)).catch(() => {});
    return operation;
  }, state);
  drainEndsAt = schedule.deadline + DRAIN_MS;

  await sleep(DURATION_SECONDS * 1000 + DRAIN_MS);
  accepting = false;
  schedule.stop();
  for (const timer of pollTimers) clearTimeout(timer);
  await Promise.allSettled([...requests]);
  const serverCpuPercent = cpu.stop();
  return summarizeRun('REST', size, run, state, serverCpuPercent);
}

function aggregateRuns(runs) {
  const numericMean = (key) => round(mean(runs.map((row) => row[key]).filter(Number.isFinite)));
  return {
    protocol: runs[0].protocol,
    clients: runs[0].clients,
    run: 'mean',
    sent: Math.round(numericMean('sent')),
    received: Math.round(numericMean('received')),
    lost: Math.round(numericMean('lost')),
    errors: Math.round(numericMean('errors')),
    duplicates: Math.round(numericMean('duplicates')),
    mean_latency_ms: numericMean('mean_latency_ms'),
    p95_latency_ms: numericMean('p95_latency_ms'),
    server_cpu_percent: numericMean('server_cpu_percent'),
  };
}

async function main() {
  const base = new URL(BASE_URL);
  const port = Number(base.port || (base.protocol === 'https:' ? 443 : 80));
  const health = await request('/health');
  if (!health.response.ok) {
    throw new Error(`Server health check failed at ${BASE_URL}/health`);
  }

  const rows = [];
  console.log(`Scalability test: ${BASE_URL}`);
  console.log(`Sizes: ${SIZES.join(', ')} | duration: ${DURATION_SECONDS}s | repeats: ${REPEATS}`);
  console.log(`Run id: ${RUN_ID}`);

  for (const protocol of ['socket.io', 'REST']) {
    for (const size of SIZES) {
      console.log(`\nPreparing ${size} ${protocol} clients...`);
      const users = await prepareUsers(protocol, size, size);
      const runs = [];

      for (let run = 1; run <= REPEATS; run += 1) {
        console.log(`  ${protocol} N=${size} run ${run}/${REPEATS}`);
        const row = protocol === 'socket.io'
          ? await runSocketScenario(users, size, run, port)
          : await runRestScenario(users, size, run, port);
        runs.push(row);
        rows.push(row);
        console.log(
          `    sent=${row.sent} received=${row.received} lost=${row.lost} ` +
          `errors=${row.errors} duplicates=${row.duplicates} ` +
          `mean=${row.mean_latency_ms ?? 'n/a'}ms p95=${row.p95_latency_ms ?? 'n/a'}ms ` +
          `serverCPU=${row.server_cpu_percent ?? 'n/a'}%`,
        );
      }

      rows.push(aggregateRuns(runs));
    }
  }

  mkdirSync(dirname(RESULTS_PATH), { recursive: true });
  writeFileSync(RESULTS_PATH, toCsv(rows), 'utf8');
  console.log(`\nRaw results saved to ${RESULTS_PATH}`);
}

main().catch((error) => {
  console.error(`Scalability test failed: ${error.message}`);
  process.exitCode = 1;
});