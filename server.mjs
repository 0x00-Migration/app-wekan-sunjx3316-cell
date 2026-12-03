import { chunkSize, packet, receiver } from './workers/protocol.mjs';
import { handoffParameter, startup } from './startup.mjs';
import { backendHost } from './workers/backend-host.mjs';

const { info, spawnWorker, onShutdown, legacy } = await backendHost(import.meta.url);

const pending = new Map();
const waitingDocuments = new Set();
const host = 'http://acde.local';
const cjkMarkup = `<style id="wekan-cjk">
@font-face {
  font-family: "WeKan CJK";
  src: url("/__wekan/unifont-17.0.05.otf") format("opentype");
  font-display: swap;
  unicode-range: U+2E80-303F, U+3100-312F, U+31A0-31BF, U+3400-4DBF,
    U+4E00-9FFF, U+F900-FAFF, U+FE10-FE1F, U+FE30-FE4F, U+FF00-FFEF;
}

html body:not(.has-ui-font) {
  font-family: Roboto, Poppins, "Helvetica Neue", Arial, Helvetica, "WeKan CJK", sans-serif;
}

html body.has-ui-font,
html body.has-ui-font :is(button, input, textarea, select, .wekan-form-control) {
  font-family: var(--wekan-ui-font), "WeKan CJK" !important;
}
</style>`;
let worker, phase = 'idle', lastError = '', nextId = 0, generation = 0;
let progress = 'install';
let writes = Promise.resolve();
let nextNativeDocument = 0;
function send(control, bytes, isActive) {
  const current = worker;
  const token = generation;
  const data = packet(control, bytes);
  const write = writes.then(() => {
    if (token === generation && (!isActive || isActive())) return current.write(data);
  });
  writes = write.catch(() => {});
  return write;
}
function finishRequest(id, error) {
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  item.dispose();
  if (error) {
    if (item.stream) item.stream.error(error);
    else item.reject(error);
  }
  return item;
}
function interruptRequests(message) {
  for (const id of pending.keys()) finishRequest(id, new Error(message));
}
function waitForStartup(signal) {
  return new Promise(resolve => {
    function finish() {
      waitingDocuments.delete(finish);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    waitingDocuments.add(finish);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
function releaseWaitingDocuments() {
  for (const finish of waitingDocuments) finish();
}
function fail(message) {
  phase = 'failed';
  lastError = message;
  releaseWaitingDocuments();
  interruptRequests(message);
}
function start() {
  const token = ++generation;
  writes = Promise.resolve();
  phase = 'starting';
  progress = 'install';
  lastError = '';
  const exe = /win/i.test(info.os) ? 'bun.exe' : 'bun';
  const path = info.packageRoot.replace(/[\\/]$/, '') + '/backend/workers/bridge.mjs';
  const decode = receiver(({ type, id, headers, status, message }, body) => {
    if (token !== generation) return;
    if (type === 'progress') { progress = message; return; }
    if (type === 'ready') {
      phase = 'ready';
      releaseWaitingDocuments();
      return;
    }
    if (type === 'failure') { fail(message); return; }
    const item = pending.get(id);
    if (!item) return;
    if (type === 'headers') {
      const noBody = item.method === 'HEAD' || [204, 205, 304].includes(status);
      const stream = noBody ? null : new ReadableStream({
        start(controller) { item.stream = controller; },
        cancel() { return item.cancel(); }
      });
      item.resolve(new Response(stream, { status, headers }));
    } else if (type === 'body') item.stream?.enqueue(body);
    else if (type === 'end') finishRequest(id)?.stream?.close();
    else if (type === 'error') finishRequest(id, new Error(message));
  });
  try {
    worker = spawnWorker(new URL('./workers/release/' + exe, import.meta.url), [path, info.dataDir, host], {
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
  const token = generation;
  let item;
  const response = new Promise((resolve, reject) => { item = { resolve, reject, method: request.method }; });
  let reader, uploadDone = !request.body;
  const isActive = () => pending.has(id) && token === generation;
  const abort = () => { void item.cancel(new Error('Request cancelled')); };
  item.dispose = () => {
    request.signal?.removeEventListener('abort', abort);
    if (!uploadDone) {
      const source = reader || (request.body.locked ? null : request.body);
      if (source) void source.cancel().catch(() => {});
    }
    reader?.releaseLock();
    reader = undefined;
  };
  item.cancel = async error => {
    if (finishRequest(id, error) && token === generation) {
      await send({ type: 'cancel', id }).catch(() => {});
    }
  };
  pending.set(id, item);
  if (request.signal?.aborted) {
    finishRequest(id, new Error('Request cancelled'));
    return response;
  }
  request.signal?.addEventListener('abort', abort, { once: true });
  (async () => {
    const headers = new Headers(request.headers);
    headers.delete('acde-window');
    headers.delete('acde-document');
    await send({ type: 'request', id, method: request.method, path: url.pathname + url.search, headers: [...headers] }, undefined, isActive);
    if (!isActive()) return;
    if (request.body) {
      reader = request.body.getReader();
      while (isActive()) {
        const { value, done } = await reader.read();
        if (!isActive()) return;
        if (done) {
          uploadDone = true;
          reader.releaseLock();
          reader = undefined;
          break;
        }
        for (let pos = 0; pos < value.length && isActive(); pos += chunkSize) {
          await send({ type: 'body', id }, value.subarray(pos, pos + chunkSize), isActive);
        }
      }
    }
    if (isActive()) await send({ type: 'end', id }, undefined, isActive);
  })().catch(item.cancel);
  return response;
}
async function retry() {
  if (phase !== 'failed') return;
  phase = 'starting';
  generation++;
  if (worker) {
    await worker.closeStdin().catch(() => {});
    let timer;
    try {
      await Promise.race([worker.exited, new Promise(resolve => {
        timer = setTimeout(() => { worker.terminate(); resolve(); }, 2750);
      })]);
    } finally { clearTimeout(timer); }
  }
  start();
}
const application = {
  async fetch(request) {
    const url = new URL(request.url);
    if (phase === 'idle') start();
    if (url.pathname === '/__wekan/status') return Response.json({ phase, progress, message: lastError }, { headers: { 'cache-control': 'no-store' } });
    if (url.pathname === '/__wekan/retry') {
      if (request.method !== 'POST' || request.headers.get('X-WeKan-Retry') !== '1') return new Response('', { status: 403 });
      await retry();
      return Response.json({phase});
    }
    const wantsDocument = request.method === 'GET' &&
      (url.pathname === '/' || request.headers.has('acde-document') || request.headers.get('accept')?.includes('text/html'));
    if (wantsDocument && url.searchParams.get(handoffParameter) === '1') {
      // On the desktop, navigating can replace the window and start a new
      // backend. Serve Meteor from this destination once that worker is ready.
      while (phase === 'starting' && !request.signal?.aborted) await waitForStartup(request.signal);
      if (request.signal?.aborted) return new Response('WeKan connection interrupted', { status: 502 });
      url.searchParams.delete(handoffParameter);
    }
    if (phase !== 'ready') {
      if (wantsDocument)
        return new Response(startup, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      return new Response('WeKan is starting', { status: 503, headers: { 'retry-after': '2' } });
    }
    try {
      const reply = await forward(request,url);
      const isDocument = request.method === 'GET' && reply.status === 200 && reply.headers.get('content-type')?.includes('text/html');
      if (!isDocument || !wantsDocument) return reply;
      const html = await reply.text();
      const headers = new Headers(reply.headers);
      headers.delete('content-length');
      headers.delete('etag');
      const isMeteor = html.includes('__meteor_runtime_config__');
      if (isMeteor && request.headers.has('acde-document') && request.headers.has('acde-window')) {
        // Dopame limits concurrent page-resource requests. Space document
        // delivery so two windows do not start Meteor's resource burst together.
        const now = Date.now();
        const scheduled = Math.max(now, nextNativeDocument);
        nextNativeDocument = scheduled + 800;
        if (scheduled > now) await new Promise(resolve => setTimeout(resolve, scheduled - now));
      }
      // The older native loader only executes ES modules from package-local files.
      const tools = legacy && request.headers.has('acde-window') ? '/wekan-tools.mjs' : '/__wekan/tools.mjs';
      const body = isMeteor
        ? html.replace(/<\/head>/i, () => cjkMarkup + '</head>')
          .replace(/<\/body>/i,`<script type="module" src="${tools}"></script></body>`)
        : html;
      return new Response(body,{status:reply.status,headers});
    }
    catch { return new Response('WeKan connection interrupted', { status: 502 }); }
  },
  async shutdown() {
    if (!worker) return;
    generation++;
    fail('WeKan worker stopped');
    await worker.closeStdin().catch(() => {});
    // The host grants three seconds before it reaps the worker's whole process tree.
    let timer;
    try {
      await Promise.race([worker.exited, new Promise(resolve => { timer = setTimeout(resolve, 2750); })]);
    } finally { clearTimeout(timer); }
  }
};

onShutdown?.(() => application.shutdown());
export default application;
