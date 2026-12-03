import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { registerHooks } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { packet, receiver } from '../workers/protocol.mjs';

const origin = 'http://acde.local';
const workers = [];
const documentHeaders = { 'acde-document': '1', 'acde-window': '1', accept: 'text/html' };
const documentRequest = (path, signal) => new Request(new URL(path, origin), {
  headers: documentHeaders, signal
});
const documentBody = '<html><head></head><body>__meteor_runtime_config__</body></html>';
globalThis.__wekanHandoffHost = {
  info: { os: 'linux', packageRoot: '/test-package', dataDir: '/test-data' },
  spawnWorker(_exe, _args, events) {
    const exit = Promise.withResolvers();
    const frames = [];
    const worker = {
      frames, exited: exit.promise,
      reply(control, body) { events.stdout(packet(control, body)); },
      async closeStdin() { exit.resolve({ code: 0 }); }
    };
    const decode = receiver(control => {
      frames.push(control);
      if (control.type !== 'end') return;
      const { id } = control;
      worker.reply({ type: 'headers', id, status: 200, headers: [['content-type', 'text/html']] });
      worker.reply({ type: 'body', id }, new TextEncoder().encode(documentBody));
      worker.reply({ type: 'end', id });
    });
    worker.write = async bytes => decode(bytes);
    workers.push(worker);
    return worker;
  }
};
registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'acde:backend') return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,export const {info,spawnWorker}=globalThis.__wekanHandoffHost' };
} });
const openWindow = async name => (await import('../server.mjs?' + name)).default;

function runLoader(html, backend, currentURL) {
  const elements = Object.fromEntries(['state', 'explain', 'retry'].map(id => [id, {}]));
  const navigations = [];
  const timers = [];
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    URL, navigator: { language: 'en' },
    document: { documentElement: {}, getElementById: id => elements[id] },
    location: {
      href: currentURL,
      reload() { navigations.push(currentURL); },
      assign(url) { navigations.push(url); }
    },
    fetch: (path, options) => backend.fetch(new Request(new URL(path, origin), options)),
    setTimeout: callback => timers.push(callback)
  });
  return { elements, navigations, timers };
}

const originalPath = '/b/example/retained-board?view=mine&filter=release';
const originalURL = origin + originalPath + '#checklist';
const launcher = await openWindow('launcher');
const html = await (await launcher.fetch(documentRequest(originalURL))).text();
const page = runLoader(html, launcher, originalURL);
await tick();
assert.equal(page.navigations.length, 0);
assert.match(page.elements.state.textContent, /Checking/);
workers.at(-1).reply({ type: 'ready' });
await page.timers.shift()();
assert.equal(page.navigations.length, 1);
const target = new URL(page.navigations[0]);
assert.equal(target.searchParams.get('__wekan_open'), '1', 'the loader must hand off instead of reloading its own document');
assert.equal(target.pathname, '/b/example/retained-board');
assert.equal(target.searchParams.get('view'), 'mine');
assert.equal(target.searchParams.get('filter'), 'release');
assert.equal(target.hash, '#checklist');
await launcher.shutdown();

const nextWindow = await openWindow('next-window');
const doc = nextWindow.fetch(documentRequest(target));
let delivered = false;
void doc.then(() => { delivered = true; });
await tick();
assert.equal(delivered, false, 'a replacement backend must wait for the original document');
const status = await nextWindow.fetch(new Request(origin + '/__wekan/status'));
assert.equal((await status.json()).phase, 'starting');
assert.equal((await nextWindow.fetch(new Request(origin + '/app.js'))).status, 503);
const cancelled = new AbortController();
const cancelledRequest = documentRequest(target, cancelled.signal);
const interrupted = nextWindow.fetch(cancelledRequest);
cancelled.abort();
assert.equal((await interrupted).status, 502);
assert.equal(getEventListeners(cancelledRequest.signal, 'abort').length, 0);
const worker = workers.at(-1);
worker.reply({ type: 'ready' });
const pageResponse = await doc;
assert.equal(pageResponse.status, 200);
assert.match(await pageResponse.text(), /__meteor_runtime_config__/);
assert.deepEqual(worker.frames.filter(frame => frame.type === 'request').map(frame => frame.path), [originalPath]);
await nextWindow.shutdown();

const failingWindow = await openWindow('failing-window');
const failedDocument = failingWindow.fetch(documentRequest(target));
workers.at(-1).reply({ type: 'failure', message: 'database is unavailable' });
const errorPage = runLoader(await (await failedDocument).text(), failingWindow, target.href);
await tick();
assert.match(errorPage.elements.state.textContent, /database is unavailable/);
assert.equal(errorPage.elements.retry.hidden, false);
assert.equal(errorPage.navigations.length, 0);
await errorPage.elements.retry.onclick();
await tick();
assert.equal((await (await failingWindow.fetch(new Request(origin + '/__wekan/status'))).json()).phase, 'starting');
workers.at(-1).reply({ type: 'ready' });
await errorPage.timers.shift()();
assert.deepEqual(errorPage.navigations, [target.href]);
await failingWindow.shutdown();
console.log('PASS replacement backend serves the original widget route, releases cancelled waits, and keeps the startup retry');
