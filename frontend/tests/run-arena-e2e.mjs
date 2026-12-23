import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const frontend = fileURLToPath(new URL('../', import.meta.url));
const children = [];
const host = '127.0.0.1';

function reservePort(requested) {
  const port = Number(requested);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid test port: ${requested}`);
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(port, host, () => resolve(listener));
  });
}

function start(command, args, options, stopFile) {
  const child = spawn(command, args, {
    windowsHide: true, stdio: 'inherit', ...options,
  });
  const done = new Promise(resolve => {
    child.once('exit', code => resolve(code ?? 1));
    child.once('error', error => { console.error(error.message); resolve(1); });
  });
  const entry = { child, done, stopFile };
  children.push(entry);
  return entry;
}

async function ready(entry, url, playersRequired = false) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (!entry.child.pid || entry.child.exitCode !== null || entry.child.signalCode !== null) break;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (playersRequired && response.ok) {
        const players = await response.json();
        if (players.filter(player => player.online).length === 3) return;
      } else {
        await response.body?.cancel();
        if (response.ok) return;
      }
    } catch {}
    await sleep(150);
  }
  throw new Error(`Test service did not become ready at ${url}`);
}

let stopping;
function stop() {
  stopping ??= Promise.all(children.map(async ({ child, done, stopFile }) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (stopFile) await writeFile(stopFile, '');
    else child.kill();
    const exited = await Promise.race([done.then(() => true), sleep(6500, false, { ref: false })]);
    if (!exited) child.kill();
  }));
  return stopping;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void stop().then(() => { process.exitCode = 130; }); });
}

const reservations = [];
try {
  for (const [variable, defaultPort] of [
    ['GOMOKU_E2E_FRONTEND_PORT', 4175], ['GOMOKU_E2E_BACKEND_PORT', 18083], ['GOMOKU_E2E_TCP_PORT', 18768],
  ]) {
    reservations.push(await reservePort(process.env[variable] ?? defaultPort));
  }
  const [web, backend, tcp] = reservations.map(listener => listener.address().port);
  await Promise.all(reservations.splice(0).map(listener => new Promise(resolve => listener.close(resolve))));

  const appUrl = `http://${host}:${web}`;
  const backendUrl = `http://${host}:${backend}`;
  const data = `.test-data-frontend/p2a-playwright-${randomUUID()}`;
  const folder = join(root, data);
  await mkdir(folder, { recursive: true });
  const services = {
    ...process.env, GOMOKU_BACKEND: backendUrl, GOMOKU_E2E_APP_URL: appUrl,
    GOMOKU_E2E_BACKEND_URL: backendUrl, GOMOKU_E2E_DATA: data,
  };
  const judge = start(process.env.GOMOKU_PYTHON ?? 'python', [
    '-X', 'utf8', '-B', '-m', 'frontend.tests.serve_arena', String(backend), String(tcp), data,
  ], { cwd: root }, join(folder, 'stop-test-server'));
  const vite = start(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(web)], {
    cwd: frontend, env: services,
  });
  await Promise.all([ready(judge, backendUrl + '/api/players', true), ready(vite, appUrl)]);
  if (!stopping) {
    const browserTests = start(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)], {
      cwd: frontend, env: services,
    });
    process.exitCode = await browserTests.done;
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const listener of reservations) listener.close();
  await stop();
}
