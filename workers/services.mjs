import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { get } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { install } from './install.mjs';

const runtime = fileURLToPath(new URL('./release/', import.meta.url));
const windows = process.platform === 'win32';

async function endpoint(socketDir, name) {
  if (!windows) return { path: join(socketDir, name + '.sock') };
  const server = createServer();
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const address = { host: '127.0.0.1', port: server.address().port };
  await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));
  return address;
}
function reachable(target) {
  return new Promise(resolve => {
    const socket = connect(target);
    const done = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(800, () => done(false));
    socket.on('error', () => done(false)).on('connect', () => done(true));
  });
}
function isReady(target) {
  return new Promise(resolve => {
    const req = get({ ...target, path: '/sockjs/info' }, res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(1500, () => req.destroy());
    req.on('error', () => resolve(false));
  });
}
export async function startServices(dataDir, origin, signal, report = () => {}) {
  const data = resolve(dataDir);
  for (const folder of ['state', 'sqlite', 'attachments']) await mkdir(join(data, folder), { recursive: true, mode: 0o700 });
  const bundle = await install(runtime, data, report, signal);
  const socketDir = await mkdtemp(join(tmpdir(), 'wekan-'));
  const db = await endpoint(socketDir, 'db');
  const app = await endpoint(socketDir, 'app');
  const target = windows ? app : { socketPath: app.path };
  const children = new Set();
  let failure;
  let stopping = false;
  let stopped;
  let onCrash;
  const crashed = new Promise(resolve => { onCrash = resolve; });
  const stop = () => stopped ||= (async () => {
    stopping = true;
    const reverse = [...children].reverse();
    for (const child of reverse) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const closed = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 1200);
      await closed;
      clearTimeout(timer);
    }
    await rm(socketDir, { recursive: true, force: true });
  })();
  signal?.addEventListener('abort', stop, {once:true});
  function ensureRunning() {
    if (failure) throw failure;
    if (stopping || signal?.aborted) throw new Error('Startup cancelled');
  }
  function launch(name, program, args, cwd, env) {
    // A progress callback may have yielded while shutdown stopped the existing children.
    ensureRunning();
    const child = spawn(program, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    child.stdout.pipe(process.stderr, { end: false });
    child.stderr.pipe(process.stderr, { end: false });
    function failed(message) {
      if (stopping || failure) return;
      failure = new Error(name + ' ' + message);
      onCrash(failure);
      void stop();
    }
    child.on('error', err => failed(err.message));
    child.on('close', (code, signal) => { children.delete(child); failed('exited (' + (signal || code) + ')'); });
  }
  async function wait(check, label, timeoutMs) {
    const deadline = performance.now() + timeoutMs;
    do {
      ensureRunning();
      if (await check()) {
        ensureRunning();
        return;
      }
      await delay(250);
    } while (performance.now() < deadline);
    throw new Error(label + ' timed out');
  }
  try {
    ensureRunning();
    await report('database');
    const dbArgs = ['--handler=sqlite', '--telemetry=disable', '--debug-addr=', '--state-dir=' + join(data, 'state'),
      '--sqlite-url=file:./sqlite/', '--listen-addr=' + (windows ? '127.0.0.1:' + db.port : '')];
    if (!windows) dbArgs.push('--listen-unix=' + db.path);
    launch('FerretDB', join(runtime, windows ? 'ferretdb.exe' : 'ferretdb'), dbArgs, data, process.env);
    await wait(() => reachable(db), 'FerretDB', 90000);
    await report('board');
    const mongo = windows ? '127.0.0.1:' + db.port : encodeURIComponent(db.path);
    const env = { ...process.env, NODE_ENV: 'production', ROOT_URL: origin, MONGO_URL: 'mongodb://' + mongo + '/wekan?directConnection=true',
      WRITABLE_PATH: join(data, 'attachments'), DISABLE_WEBSOCKETS: '1', DISABLE_SOCKJS_CORS: '1', WITH_API: 'true',
      BIND_IP: '127.0.0.1', PORT: windows ? String(app.port) : '0' };
    delete env.MONGO_OPLOG_URL;
    if (!windows) { env.UNIX_SOCKET_PATH = app.path; env.UNIX_SOCKET_PERMISSIONS = '600'; }
    const boardArgs = ['--no-install'];
    if (!windows) {
      // Bun 1.4.5 aborted during DFG-to-FTL compilation in the Dopame guest.
      env.BUN_JSC_useFTLJIT = 'false';
      boardArgs.push('--preload', fileURLToPath(new URL('./sockjs-heartbeat.mjs', import.meta.url)));
    }
    boardArgs.push('index.mjs');
    launch('WeKan', join(runtime, windows ? 'bun.exe' : 'bun'), boardArgs, bundle, env);
    // The board server loads the installed bundle and checks the persisted schema on a cold boot.
    await wait(() => isReady(target), 'WeKan', 240000);
    ensureRunning();
    return { bundle, target, stop, crashed };
  } catch (error) {
    await stop();
    throw error;
  }
}
