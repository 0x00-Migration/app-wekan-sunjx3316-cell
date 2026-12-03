import { request } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { startServices } from './services.mjs';
import { chunkSize, packet, receiver } from './protocol.mjs';

const pending = new Map();
const active = new Map();
const pageTools = await readFile(new URL('../public/wekan-tools.mjs',import.meta.url));
let services;
const lifetime = new AbortController();
let closing = false;
let queue = Promise.resolve();
function send(control, body) {
  const data = packet(control, body);
  queue = queue.then(() => new Promise((resolve, reject) => {
    process.stdout.write(data, err => err ? reject(err) : resolve());
  }));
  return queue;
}

// Meteor keeps the PDF export font in its private assets. Serve only that
// unmodified file from the verified runtime, on demand.
async function sendFont(id, method) {
  const path = join(services.bundle, 'programs/server/assets/app/fonts/unifont/unifont-17.0.05.otf');
  let cancelled = false;
  let stream;
  active.set(id, { destroy() { cancelled = true; stream?.destroy(); } });
  try {
    const { size } = await stat(path);
    if (cancelled) return;
    await send({ id, type: 'headers', status: 200, headers: [
      ['Content-Type', 'font/otf'],
      ['Content-Length', String(size)],
      ['Cache-Control', 'public, max-age=31536000, immutable']
    ] });
    if (cancelled) return;
    if (method === 'GET') {
      stream = createReadStream(path, { highWaterMark: chunkSize });
      for await (const part of stream) {
        if (cancelled) return;
        await send({ id, type: 'body' }, part);
      }
    }
    if (!cancelled) await send({ id, type: 'end' });
  } catch (error) {
    if (!cancelled) await send({ id, type: 'error', message: error.message });
  } finally {
    active.delete(id);
  }
}

async function close() {
  if (closing) return;
  closing = true;
  lifetime.abort();
  for (const upstream of pending.values()) upstream.destroy();
  for (const upstream of active.values()) upstream.destroy();
  if (services) await services.stop();
  else await serviceStartup.catch(() => {});
  process.exit(0);
}
process.stdin.on('end', close);
process.on('SIGTERM', close);
process.on('SIGINT', close);
process.on('uncaughtException', async error => { console.error(error.message); await close(); });
const receive = receiver((message, payload) => {
  const { id, type } = message;
  if (type === 'cancel') {
    pending.get(id)?.destroy();
    active.get(id)?.destroy();
    return;
  }
  if (type === 'body') { pending.get(id)?.write(payload); return; }
  if (type === 'end') { pending.get(id)?.end(); return; }
  if (type !== 'request' || !services || !message.path.startsWith('/')) return;
  if (message.path === '/__wekan/unifont-17.0.05.otf' && ['GET', 'HEAD'].includes(message.method)) {
    void sendFont(id, message.method);
    return;
  }
  // For a server-rendered "/" entry, acdev 2.0.7 does not copy a public asset
  // merely referenced by returned HTML. Only this named module is served here.
  if (message.path==='/__wekan/tools.mjs' && ['GET','HEAD'].includes(message.method)) {
    void (async () => {
      await send({id,type:'headers',status:200,headers:[['Content-Type','text/javascript; charset=utf-8'],['Cache-Control','no-cache']]});
      if (message.method==='GET') {
        for(let offset=0;offset<pageTools.length;offset+=chunkSize)
          await send({id,type:'body'},pageTools.subarray(offset,offset+chunkSize));
      }
      await send({id,type:'end'});
    })();
    return;
  }
  const headers = Object.fromEntries(message.headers);
  delete headers.connection;
  delete headers['transfer-encoding'];
  delete headers['accept-encoding'];
  const upstream = request({ ...services.target, method: message.method, path: message.path, headers }, async res => {
    pending.delete(id);
    active.set(id, res);
    try {
      const entries = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        if (!['connection', 'transfer-encoding', 'keep-alive'].includes(res.rawHeaders[i].toLowerCase()))
          entries.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
      }
      await send({ id, type: 'headers', status: res.statusCode, headers: entries });
      for await (const part of res) {
        for (let i = 0; i < part.length; i += chunkSize) await send({ id, type: 'body' }, part.subarray(i, i + chunkSize));
      }
      await send({ id, type: 'end' });
    } catch (error) {
      await send({ id, type: 'error', message: error.message });
    } finally {
      active.delete(id);
    }
  });
  pending.set(id, upstream);
  upstream.on('error', error => { pending.delete(id); void send({ id, type: 'error', message: error.message }); });
});
process.stdin.on('data', receive);
const serviceStartup = startServices(process.argv[2], process.argv[3], lifetime.signal,
  message => send({type:'progress',message}));
try {
  services = await serviceStartup;
  await send({ type: 'ready' });
  const error = await services.crashed;
  await send({ type: 'failure', message: error.message });
} catch (error) {
  await send({ type: 'failure', message: error.message });
}
await close();
