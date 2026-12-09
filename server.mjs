import { chunkSize, packet, receiver } from './workers/protocol.mjs';
import { startup } from './startup.mjs';
import { backendHost } from './workers/backend-host.mjs';
import { createCompanionRelay } from './workers/companion-relay.mjs';
import { staticCompanionAssets } from './workers/companion-static.mjs';

const { info, spawnWorker, onShutdown, legacy } = await backendHost(import.meta.url);
let checkpoint;
let persistent = false;
let companion, companionAssets;
if (legacy && info.os === 'linux') {
  const { createCheckpoint, volatileData } = await import('./workers/checkpoint.mjs');
  persistent = !(await volatileData(info.dataDir));
  checkpoint = createCheckpoint(info.dataDir,{stop:stopForSave, resume:resumeAfterSave, persistent});
  await checkpoint.initialize();
}

const pending = new Map();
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
@media (max-height: 820px) {
  section.auth-layout {
    flex-shrink: 0;
    justify-content: flex-start;
  }
  section.auth-layout > .at-form-landing-logo {
    height: 0;
    margin: 8px 0 0;
    overflow: hidden;
  }
  section.auth-layout > img, section.auth-layout > a > img {
    width: auto;
    height: 64px;
    max-width: 90vw;
    object-fit: contain;
  }
  section.auth-layout > br { display: none; }
  section.auth-layout[role="main"] {
    box-sizing: border-box;
    max-height: calc(100vh - 84px);
    padding: 8px 0 12px;
    overflow-y: auto;
  }
  section.auth-layout[role="main"] > * { flex-shrink: 0; }
  .auth-bottom-space { height: 8px; }
  .board-sidebar.is-open:has(.js-label-filter-mode) {
    max-height: calc(100vh - var(--wekan-header-height, 104px));
    overflow-y: scroll !important;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
  .board-sidebar.is-open:has(.js-label-filter-mode) > .sidebar-actions {
    position: sticky;
    top: 0;
    z-index: 1;
    background: inherit;
  }
  /* Put the existing label choices within reach before advanced filters in short windows. */
  .js-board-sidebar-content:has(> .js-label-filter-mode) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .js-board-sidebar-content:has(> .js-label-filter-mode) > :not(.js-apply-filter-preset, .js-remove-filter-preset) {
    grid-column: 1 / -1;
  }
  .js-board-sidebar-content:has(> .js-label-filter-mode) > .sidebar-view-title { order: -2; }
  .js-board-sidebar-content > :is(h3:has(+ .js-label-filter-mode), .js-label-filter-mode, .js-label-filter-mode + .sidebar-list) {
    order: -1;
  }
  .js-board-sidebar-content > .js-label-filter-mode { justify-self: start; }
}
@media (min-width: 801px) and (max-height: 820px) {
  /* Keep the member menu's original session actions below one scrolling list. */
  .pop-over[data-popup="memberMenuPopup"] {
    height: min(600px, calc(100vh - 24px));
    box-sizing: border-box;
  }
  .pop-over[data-popup="memberMenuPopup"] > .header { position: relative; }
  .pop-over[data-popup="memberMenuPopup"] > .content-wrapper {
    padding-top: 0;
    overflow: hidden !important;
  }
  .pop-over[data-popup="memberMenuPopup"] .content-container {
    height: 100%;
    max-height: none;
  }
  .pop-over[data-popup="memberMenuPopup"] .content:not(.no-height) {
    height: 100%;
    display: flex !important;
    flex-direction: column;
    columns: auto;
    overflow: hidden !important;
  }
  .pop-over[data-popup="memberMenuPopup"] .content > .pop-over-list:first-of-type {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
  .pop-over[data-popup="memberMenuPopup"] .content > hr,
  .pop-over[data-popup="memberMenuPopup"] .content > hr + .pop-over-list {
    flex: 0 0 auto;
  }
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
function fail(message) {
  phase = 'failed';
  lastError = message;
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
    if (type === 'ready') { phase = 'ready'; return; }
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
    worker = spawnWorker(new URL('./workers/release/' + exe, import.meta.url), [path, checkpoint?.dataDir ?? info.dataDir, host], {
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
  item.mutating = !['GET','HEAD','OPTIONS'].includes(request.method) &&
    !/\/sockjs\/[^/]+\/[^/]+\/(xhr|xhr_streaming|jsonp)$/.test(url.pathname);
  // Idle SockJS connects/subscriptions never edit a restored board. Unknown
  // messages and large batches count as writes so their data is preserved.
  const tracksWrites = checkpoint?.tracksWrites && item.mutating;
  let ddp = tracksWrites && url.pathname.endsWith('/xhr_send') ? [] : null;
  let inspectionBytes = 0;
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
    if (tracksWrites && !ddp) checkpoint.noteWrite();
    const headers = new Headers(request.headers);
    headers.delete('acde-window');
    headers.delete('acde-document');
    headers.delete('X-WeKan-Open');
    headers.delete('X-WeKan-Checkpoint');
    headers.delete('X-WeKan-Companion-Document');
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
        if (ddp) {
          inspectionBytes += value.length;
          if (inspectionBytes <= 65536) ddp.push(Buffer.from(value));
          else { checkpoint.noteWrite(); ddp = null; }
        }
        for (let pos = 0; pos < value.length && isActive(); pos += chunkSize) {
          await send({ type: 'body', id }, value.subarray(pos, pos + chunkSize), isActive);
        }
      }
    }
    if (isActive()) {
      if (ddp) {
        try {
          const messages = JSON.parse(Buffer.concat(ddp).toString('utf8'));
          if (messages.some(text => !['connect','sub','unsub','ping','pong'].includes(JSON.parse(text).msg))) checkpoint.noteWrite();
        } catch { checkpoint.noteWrite(); }
      }
      await send({ type: 'end', id }, undefined, isActive);
    }
  })().catch(item.cancel);
  return response;
}
let retiring;
function resumeAfterSave() {
  if (retiring) { void retiring.then(resumeAfterSave, () => {}); return; }
  if (!worker) start();
}
async function stopForSave() {
  if (!worker) return;
  const previous = phase;
  phase = 'saving';
  const limit = Date.now() + 10000;
  while ([...pending.values()].some(item => item.mutating)) {
    if (Date.now() > limit) { phase = previous; throw new Error('An upload or board change is still in progress'); }
    await new Promise(resolve => setTimeout(resolve,50));
  }
  generation++;
  interruptRequests('Saving WeKan');
  const active = worker;
  let timer;
  retiring = (async () => {
    await active.closeStdin().catch(() => active.terminate());
    const result = await active.exited;
    worker = undefined; phase = 'idle';
    return result;
  })().finally(() => { retiring = undefined; });
  try {
    const result = await Promise.race([
      retiring,
      new Promise((_,reject) => { timer = setTimeout(() => reject(new Error('WeKan services did not close')),15000); }),
    ]);
    if (result.code !== 0) throw new Error('WeKan services stopped unexpectedly');
  } finally { clearTimeout(timer); }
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
    if (url.pathname === '/__wekan/companion/setup') {
      const token = request.headers.get('X-WeKan-Companion');
      if (companion || !checkpoint?.canOpenCompanion(request) || !/^[0-9a-f]{64}$/.test(token ?? ''))
        return new Response(null,{status:403});
      if (phase === 'ready') {
        // Some native hosts already share this backend across their windows.
        return new Response(null,{status:204,headers:{'X-WeKan-Shared-Backend':'1'}});
      }
      if (phase !== 'idle') return new Response(null,{status:409});
      companion = createCompanionRelay({
        windowId:request.headers.get('acde-window'),token,limits:{pollMs:1800},
      });
      companionAssets = staticCompanionAssets(info.packageRoot);
      console.info('WeKan board companion connected without spawning a separate database');
      return new Response(null,{status:204});
    }
    if (companion) {
      const control = companion.control(request,url);
      if (control) return control;
      return await companionAssets(request,url) || companion.accept(request,url);
    }
    const id = request.headers.get('acde-window');
    // A standalone browser has no native window to coordinate checkpoint restore.
    const nativeCheckpoint = checkpoint && (!persistent || id);
    if (nativeCheckpoint) {
      const control = checkpoint.handle(request,url);
      if (control) return control;
      if (id && request.method === 'GET' && !request.headers.has('X-WeKan-Open') &&
          (url.pathname === '/' || request.headers.get('accept')?.includes('text/html'))) {
        const token = checkpoint.register(id);
        if (token !== null) return new Response(startup.replace('<title>WeKan</title>',
          '<title>WeKan</title><meta name="wekan-checkpoint" content="' + token + '">'),
          {headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}});
      }
      if (!checkpoint.running()) {
        if (url.pathname === '/__wekan/status') return Response.json({phase:'starting',progress:'install',message:''},{headers:{'cache-control':'no-store'}});
        return new Response('WeKan is preparing local storage',{status:503,headers:{'retry-after':'1'}});
      }
    }
    if (phase === 'idle') start();
    if (url.pathname === '/__wekan/status') return Response.json({ phase, progress, message: lastError }, { headers: { 'cache-control': 'no-store' } });
    if (url.pathname === '/__wekan/retry') {
      if (request.method !== 'POST' || request.headers.get('X-WeKan-Retry') !== '1') return new Response('', { status: 403 });
      await retry();
      return Response.json({phase});
    }
    if (phase !== 'ready') {
      if (request.method === 'GET' && (url.pathname === '/' || request.headers.get('acde-document') || request.headers.get('accept')?.includes('text/html')))
        return new Response(startup, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      return new Response('WeKan is starting', { status: 503, headers: { 'retry-after': '2' } });
    }
    try {
      const reply = await forward(request,url);
      const isDocument = request.method === 'GET' && reply.status === 200 && reply.headers.get('content-type')?.includes('text/html');
      if (!isDocument || !(url.pathname === '/' || request.headers.has('acde-document') || request.headers.get('accept')?.includes('text/html'))) return reply;
      const html = await reply.text();
      const headers = new Headers(reply.headers);
      headers.delete('content-length');
      headers.delete('etag');
      const isMeteor = html.includes('__meteor_runtime_config__');
      const handoff = request.headers.get('X-WeKan-Open') === '1';
      if (isMeteor && handoff) {
        headers.set('X-WeKan-Document', '1');
        headers.set('cache-control', 'no-store');
      }
      if (isMeteor && (handoff || (request.headers.has('acde-document') && request.headers.has('acde-window')))) {
        // Dopame limits concurrent page-resource requests. Space document
        // delivery so two windows do not start Meteor's resource burst together.
        const now = Date.now();
        const scheduled = Math.max(now, nextNativeDocument);
        nextNativeDocument = scheduled + 800;
        if (scheduled > now) await new Promise(resolve => setTimeout(resolve, scheduled - now));
      }
      // This URL is a package-local module in Dopame and is served by the worker in browser previews.
      const tools = '/wekan-tools.mjs';
      let peer = '';
      if (nativeCheckpoint) {
        peer = request.headers.has('X-WeKan-Companion-Document')
          ? '<meta name="wekan-companion-page" content="1">' : '<meta name="wekan-native-peer" content="1">';
      }
      const body = isMeteor
        ? html.replace(/<\/head>/i, () => cjkMarkup + peer + '</head>')
          .replace(/<\/body>/i,`<script type="module" src="${tools}"></script></body>`)
        : html;
      return new Response(body,{status:reply.status,headers});
    }
    catch { return new Response('WeKan connection interrupted', { status: 502 }); }
  },
  async shutdown() {
    companion?.close();
    if (!worker) return;
    generation++;
    interruptRequests('WeKan worker stopped');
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
