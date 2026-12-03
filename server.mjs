import { info, spawnWorker } from 'acde:backend';
import { chunkSize, packet, receiver } from './workers/protocol.mjs';

const pending = new Map();
const host = 'http://acde.local';
let worker, phase = 'idle', lastError = '', nextId = 0, generation = 0;
let writes = Promise.resolve();
function send(control, bytes) {
  const current = worker;
  const data = packet(control, bytes);
  const write = writes.then(() => current.write(data));
  writes = write.catch(() => {});
  return write;
}
function fail(message) {
  phase = 'failed';
  lastError = message;
  for (const item of pending.values()) {
    if (item.stream) item.stream.error(new Error(message));
    else item.reject(new Error(message));
  }
  pending.clear();
}
function start() {
  const token = ++generation;
  phase = 'starting';
  lastError = '';
  const exe = /win/i.test(info.os) ? 'bun.exe' : 'bun';
  const path = info.packageRoot.replace(/[\\/]$/, '') + '/backend/workers/bridge.mjs';
  const decode = receiver(({ type, id, headers, status, message }, body) => {
    if (token !== generation) return;
    if (type === 'ready') { phase = 'ready'; return; }
    if (type === 'failure') { fail(message); return; }
    const item = pending.get(id);
    if (!item) return;
    if (type === 'headers') {
      const noBody = item.method === 'HEAD' || [204, 205, 304].includes(status);
      const stream = noBody ? null : new ReadableStream({
        start(controller) { item.stream = controller; },
        cancel() { pending.delete(id); return send({ type: 'cancel', id }); }
      });
      item.resolve(new Response(stream, { status, headers }));
    } else if (type === 'body') item.stream?.enqueue(body);
    else {
      pending.delete(id);
      if (type === 'end') item.stream?.close();
      if (type === 'error') {
        const error = new Error(message);
        if (item.stream) item.stream.error(error);
        else item.reject(error);
      }
    }
  });
  try {
    worker = spawnWorker(new URL('./workers/runtime/bundle/' + exe, import.meta.url), [path, info.dataDir, host], {
      stdout(bytes) { try { decode(bytes); } catch (e) { fail(e.message); worker.terminate(); } },
      stderr(bytes) { console.log(new TextDecoder().decode(bytes).trimEnd()); },
      error(e) { if (token === generation) fail(e.message); }
    });
    worker.exited.then(({ code }) => {
      if (token === generation && phase !== 'failed') fail('WeKan worker exited (' + code + ')');
    });
  } catch (error) { fail(error.message); }
}
async function forward(request, url) {
  const id = ++nextId;
  let item;
  const response = new Promise((resolve, reject) => { item = { resolve, reject, method: request.method }; });
  pending.set(id, item);
  const abort = () => {
    if (!pending.delete(id)) return;
    void send({ type: 'cancel', id }).catch(() => {});
    const error = new Error('Request cancelled');
    if (item.stream) item.stream.error(error); else item.reject(error);
  };
  request.signal?.addEventListener('abort', abort, { once: true });
  (async () => {
    const headers = new Headers(request.headers);
    headers.delete('acde-window');
    headers.delete('acde-document');
    await send({ type: 'request', id, method: request.method, path: url.pathname + url.search, headers: [...headers] });
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (let pos = 0; pos < value.length; pos += chunkSize) await send({ type: 'body', id }, value.subarray(pos, pos + chunkSize));
      }
    }
    await send({ type: 'end', id });
  })().catch(error => { pending.delete(id); item.reject(error); });
  return response;
}
const startup = '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>WeKan</title><style>body{background:#075873;color:white;font:18px system-ui;margin:12vh 10vw}h1{font-size:48px}button{padding:10px}</style><h1>WeKan</h1><p id="state"></p><button hidden id="retry"></button><script>const zh=navigator.language.startsWith("zh");const state=document.getElementById("state"),retry=document.getElementById("retry");retry.textContent=zh?"重试":"Retry";async function check(){const s=await(await fetch("/__wekan/status")).json();if(s.phase==="ready"){location.reload();return}state.textContent=s.phase==="failed"?(zh?"启动失败。":"Startup failed. ")+s.message:(zh?"正在打开本地看板…":"Opening your local boards…");retry.hidden=s.phase!=="failed";if(retry.hidden)setTimeout(check,800)}retry.onclick=async()=>{await fetch("/__wekan/retry",{method:"POST",headers:{"X-WeKan-Retry":"1"}});check()};check()</script></html>';
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (phase === 'idle') start();
    if (url.pathname === '/__wekan/status') return Response.json({ phase, message: lastError }, { headers: { 'cache-control': 'no-store' } });
    if (url.pathname === '/__wekan/retry') {
      if (request.method !== 'POST' || request.headers.get('X-WeKan-Retry') !== '1') return new Response('', { status: 403 });
      if (phase === 'failed') { worker?.terminate(); start(); }
      return Response.json({phase});
    }
    if (phase !== 'ready') {
      if (request.method === 'GET' && (url.pathname === '/' || request.headers.get('acde-document') || request.headers.get('accept')?.includes('text/html')))
        return new Response(startup, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      return new Response('WeKan is starting', { status: 503, headers: { 'retry-after': '2' } });
    }
    try { return await forward(request, url); }
    catch { return new Response('WeKan connection interrupted', { status: 502 }); }
  },
  async shutdown() {
    if (!worker) return;
    generation++;
    await worker.closeStdin().catch(() => {});
    // The host grants three seconds before it reaps the worker's whole process tree.
    let timer;
    try {
      await Promise.race([worker.exited, new Promise(resolve => { timer = setTimeout(resolve, 2750); })]);
    } finally { clearTimeout(timer); }
  }
};
