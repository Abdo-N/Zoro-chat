import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./overhead.js', import.meta.url));

test('overhead runner records message and idle-poll body-byte measurements', async (t) => {
  let sequence = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    let payload;

    if (req.url === '/api/auth/login') {
      payload = { token: 'test-token', user: { id: 1, username: 'sender' } };
    } else if (req.url === '/api/messages' && req.method === 'POST') {
      payload = { message: { ...body, seq: ++sequence } };
    } else if (req.url.startsWith('/api/messages?after=')) {
      payload = { messages: [] };
    } else {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const responseBody = JSON.stringify(payload);
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(responseBody),
    });
    res.end(responseBody);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  }));

  const outputDirectory = mkdtempSync(path.join(tmpdir(), 'rest-overhead-test-'));
  const outputFile = path.join(outputDirectory, 'results.csv');
  t.after(() => rmSync(outputDirectory, { recursive: true, force: true }));

  const child = spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      BASE_URL: `http://127.0.0.1:${server.address().port}`,
      SENDER_USERNAME: 'sender',
      SENDER_PASSWORD: 'password',
      RECIPIENT_ID: '2',
      MESSAGE_COUNT: '2',
      IDLE_SECONDS: '1',
      POLL_INTERVAL_MS: '100',
      RESULTS_FILE: outputFile,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);

  const csv = readFileSync(outputFile, 'utf8');
  const [header, row] = csv.trim().split('\n');
  assert.match(header, /average_message_body_bytes/);
  assert.match(header, /idle_response_body_bytes_per_minute/);
  assert.match(row, /,2,/);
  assert.ok(sequence >= 2);
});
