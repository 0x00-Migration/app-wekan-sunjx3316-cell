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
  ['/', ['text/html; charset=utf-8', '<!doctype html><html><head><title>Boards</title></head><body>Protected boards<script>window.__meteor_runtime_config__ = {};</script></body></html>']],
  ['/sign-in', ['text/html; charset=utf-8', `<!doctype html><html><head><title>Sign in</title></head>
    <body><main>Original WeKan sign-in</main><script>
      window.__meteor_runtime_config__ = {};
      window.testSession = { user: null, ready: false };
      window.Meteor = {
        userId: () => window.testSession.user,
        loggingIn: () => !window.testSession.ready,
        status: () => ({ connected: window.testSession.ready })
      };
      window.Package = { 'ostrio:flow-router-extra': { FlowRouter: {
        getRouteName: () => 'atSignIn',
        go(path) {
          history.pushState(null, '', path);
          document.querySelector('main').textContent = 'Original WeKan board list';
        }
      }} };
    </script></body></html>`]],
  [board, ['text/html; charset=utf-8', '<!doctype html><html lang="en"><head><title>Original board</title><link rel="stylesheet" href="/board.css"></head><body><main id="original-board">Original sign-in</main><script>window.__meteor_runtime_config__ = {app: "original"};</script><script src="/meteor-client.js"></script></body></html>']],
  ['/board.css', ['text/css', '#original-board { color: rgb(1, 2, 3); }']],
  ['/meteor-client.js', ['text/javascript', 'window.addEventListener("load", () => { document.getElementById("original-board").dataset.app = window.__meteor_runtime_config__.app; });']],
  ['/wekan-tools.mjs', ['text/javascript', 'document.getElementById("original-board").dataset.actions = "registered";']]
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
let nativeWindow = false;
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
    const body = Buffer.from(await reply.arrayBuffer());
    res.end(nativeWindow && req.headers['sec-fetch-mode'] === 'navigate'
      ? body.toString().replace('<title>WeKan</title>', '<title>WeKan</title><meta name="wekan-checkpoint" content="test-native-window">')
      : body);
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

  const nativePage = await browser.newPage({ locale: 'en-US' });
  await nativePage.route('**/wekan-companion.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export async function receiveCompanionRequest() {} export function closeCompanions() {}'
  }));
  await nativePage.route('**/wekan-checkpoint.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: 'export async function attach() {}'
  }));
  nativeWindow = true;
  await nativePage.goto(origin);
  await nativePage.getByText('Checking for an installed copy of WeKan…', { exact: true }).waitFor();
  const firstNativeWorker = workers.at(-1);
  const retryResponse = nativePage.waitForResponse(
    response => new URL(response.url()).pathname === '/__wekan/retry',
    { timeout: 8000 }
  );
  firstNativeWorker.reply({ type: 'failure', message: 'WeKan exited (SIGSEGV)' });
  assert.ok((await retryResponse).ok(), 'the native startup retries a crashed board process');
  assert.notEqual(workers.at(-1), firstNativeWorker);
  workers.at(-1).reply({ type: 'ready' });
  await nativePage.locator('body').getByText(/Protected boards|Original WeKan sign-in/).waitFor({ timeout: 10000 });
  assert.equal(new URL(nativePage.url()).pathname, '/sign-in');
  assert.equal(paths.filter(path => path === '/sign-in').length, 1);
  assert.ok(!paths.includes('/'), 'the protected board list must not bootstrap the native session');
  assert.equal(navigations, 2, 'sign-in must stay in the existing native window');
  console.log('PASS native root startup opens the original WeKan sign-in route without navigating the window');

  await nativePage.evaluate(() => {
    testSession.user = 'restored-user';
    document.querySelector('main').textContent = 'Change Language';
  });
  await nativePage.getByText('Change Language', { exact: true }).waitFor();
  await nativePage.evaluate(() => { testSession.ready = true; });
  await nativePage.getByText('Original WeKan board list', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(new URL(nativePage.url()).pathname, '/');
  assert.equal(navigations, 2, 'a restored login enters the boards in the current window');
  console.log('PASS late native account restoration leaves the sign-in route once the session is ready');
} finally {
  await browser.close();
  await Promise.all(packages.map(app => app.shutdown()));
  server.close();
}
