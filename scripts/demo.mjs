// demo.mjs: one-command demo startup (Abdelaziz, Slice D).
// Builds the client, starts the server (which then serves the built client
// on PORT, default 3000), waits for /health, then prints the LAN URL and a
// QR code phones can scan. Stop with Ctrl+C.
//
// Run: npm run demo
import { spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const port = process.env.PORT || '3000';
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function lanAddress() {
  const candidates = [];
  for (const ifaces of Object.values(networkInterfaces())) {
    for (const iface of ifaces ?? []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      candidates.push(iface.address);
    }
  }
  // Prefer private LAN ranges (hotspot addresses are usually 192.168.x.x).
  return candidates.find((a) => a.startsWith('192.168.')) ?? candidates[0] ?? '127.0.0.1';
}

function printQrCode(url) {
  const qr = spawnSync('qrencode', ['-t', 'ANSIUTF8', url], { encoding: 'utf8' });
  if (qr.status === 0 && qr.stdout) {
    console.log(qr.stdout);
  } else {
    console.log('(qrencode not found - type the URL above into each phone browser)');
  }
}

async function waitForHealth(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      // Server not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become ready at ${url}`);
}

console.log('Building client...');
const build = spawnSync(npmBin, ['run', 'build', '--prefix', 'client'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (build.status !== 0) {
  console.error('Client build failed; aborting demo startup.');
  process.exit(build.status ?? 1);
}

const env = { ...process.env, PORT: String(port), HOST: process.env.HOST || '0.0.0.0' };
if (!env.JWT_SECRET) {
  env.JWT_SECRET = 'demo-secret-change-me';
  console.log('WARNING: JWT_SECRET not set - using a throwaway demo secret. Set JWT_SECRET in .env for real use.');
}

const server = spawn(process.execPath, [path.join(rootDir, 'server/src/index.js')], {
  cwd: rootDir,
  env,
  stdio: 'inherit',
});

const stop = () => {
  if (!server.killed) server.kill('SIGTERM');
};
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
server.on('exit', (code) => process.exit(code ?? 0));

const localUrl = `http://127.0.0.1:${port}`;
await waitForHealth(localUrl).catch((error) => {
  console.error(error.message);
  stop();
  process.exit(1);
});

const url = `http://${lanAddress()}:${port}`;
console.log('\n==================================================');
console.log(`  Demo ready - open on every phone:`);
console.log(`  ${url}`);
console.log(`  (same URL on this laptop: ${localUrl})`);
console.log('==================================================\n');
printQrCode(url);
console.log('Waiting for phones... Ctrl+C to stop.\n');
