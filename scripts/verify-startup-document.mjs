import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { packet, receiver } from '../workers/protocol.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const board = '/b/example/retained-board?sort=title&filter=release';
const workers = [];
const packages = [];
const documents = Promise.withResolvers();
const paths = [];
const files = new Map([
  [board, ['text/html; charset=utf-8', '<!doctype html><html lang="en"><head><title>Original board</title><link rel="stylesheet" href="/board.css"></head><body><main id="original-board">Original sign-in</main><script>window.__meteor_runtime_config__ = {app: "original"};</script><script src="/meteor-client.js"></script></body></html>']],
  ['/board.css', ['text/css', '#original-board { color: rgb(1, 2, 3); }']],
  ['/meteor-client.js', ['text/javascript', 'window.addEventListener("load", () => { document.getElementById("original-board").dataset.app = window.__meteor_runtime_config__.app; });']],
  ['/__wekan/tools.mjs', ['text/javascript', 'document.getElementById("original-board").dataset.actions = "registered";']]
]);

globalThis.__wekanDocumentTestHost = {
  info: { os: 'linux', packageRoot: '/test-package', dataDir: '/test-data' },
  spawnWorker(_exe, _args, events) {
    const exit = Promise.withResolvers();
    const requests = new Map();
    const worker = {
      exited: exit.promise,
      reply(control, body) { events.stdout(packet(control, body)); },
      async closeStdin() { exit.resolve({ code: 0 }); }
    };
    const decode = receiver(({ type, id, path }) => {
      if (type === 'request') {
        requests.set(id, path);
        paths.push(path);
      } else if (type === 'end') {
        const entry = files.get(requests.get(id));
        const [mime, text] = entry || ['text/plain', 'not found'];
        worker.reply({ type: 'headers', id, status: entry ? 200 : 404, headers: [['content-type', mime]] });
        worker.reply({ type: 'body', id }, new TextEncoder().encode(text));
        worker.reply({ type: 'end', id });
        requests.delete(id);
      }
    });
    worker.write = async bytes => decode(bytes);
    workers.push(worker);
    return worker;
  }
};
registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'acde:backend') return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,export const {info,spawnWorker}=globalThis.__wekanDocumentTestHost' };
} });

let backend;
let origin;
let navigations = 0;
const server = createServer(async (req, res) => {
  try {
    // Model the official desktop replacing the backend on top-level navigation.
    // The browser and request lifecycle remain real.
    if (req.headers['sec-fetch-mode'] === 'navigate') {
      navigations++;
      if (navigations > 1) {
        documents.resolve('navigation');
        await backend.shutdown();
      }
      backend = (await import('../server.mjs?document=' + navigations)).default;
      packages.push(backend);
    }
    const reply = await backend.fetch(new Request(origin + req.url, {
      method: req.method, headers: req.headers
    }));
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(Buffer.from(await reply.arrayBuffer()));
  } catch (error) {
    res.writeHead(500);
    res.end(String(error));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = 'http://127.0.0.1:' + server.address().port;

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
try {
  const page = await browser.newPage({ locale: "en-US" });
  const deepLink = origin + board + '#checklist';
  await page.goto(deepLink);
  await page.getByText('Checking for an installed copy of WeKan…', { exact: true }).waitFor();
  await page.evaluate(() => { window.startupWindow = 123; });
  workers[0].reply({ type: 'failure', message: 'database temporarily unavailable' });
  await page.getByText('Startup failed. database temporarily unavailable', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Checking for an installed copy of WeKan…', { exact: true }).waitFor();
  assert.equal(workers.length, 2);
  workers[1].reply({ type: 'ready' });
  const winner = await Promise.race([
    documents.promise,
    page.locator('#original-board[data-app="original"][data-actions="registered"]').waitFor({ timeout: 10000 }).then(() => 'original')
  ]);
  assert.equal(winner, 'original', 'the original document must open without restarting the desktop window');
  assert.equal(navigations, 1);
  assert.equal(page.url(), deepLink);
  assert.equal(await page.evaluate(() => window.startupWindow), 123);
  assert.equal(await page.title(), 'Original board');
  assert.equal(await page.locator('#original-board').evaluate(el => getComputedStyle(el).color), 'rgb(1, 2, 3)');
  assert.equal(paths.filter(path => path === board).length, 1);
  console.log('PASS startup retry and the original Meteor scripts, window, stylesheet and widget link');
} finally {
  await browser.close();
  await Promise.all(packages.map(app => app.shutdown()));
  server.close();
}
