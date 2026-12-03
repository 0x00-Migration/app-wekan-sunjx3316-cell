import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const moduleSource = await readFile(new URL('../public/wekan-tools.mjs', import.meta.url), 'utf8');
const files = new Map([
  ['/native-tools.mjs', moduleSource.replace("'acde:open'", "'/native-open.mjs'").replace("'acde:window'", "'/native-window.mjs'")],
  ['/browser-tools.mjs', moduleSource],
  ['/native-open.mjs', 'export async function open(...args) { window.openCalls.push(args); }'],
  ['/native-window.mjs', 'export const window = { on(name, callback) { globalThis.boardRequest = callback; } };']
]);
const board = '/b/an-existing-board/retained-board?view=swimlanes';
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://acde.local');
  const module = files.get(url.pathname);
  if (module) {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(module);
    return;
  }
  const tools = url.searchParams.has('browser') ? 'browser-tools.mjs' : 'native-tools.mjs';
  const lang = url.searchParams.has('chinese') ? 'zh-CN' : 'en';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="' + lang + '"><body><script>window.openCalls = []; window.routeCalls = []; ' +
    'window.Package = {"ostrio:flow-router-extra": {FlowRouter: {go(path) { window.routeCalls.push(path); } } } };</script>' +
    '<section class="board-header-controls"><h2>Retained board</h2></section>' +
    '<main class="board-canvas"><a class="js-open-empty-add-list" title="Add List">+</a></main>' +
    '<script>window.listCalls = []; document.querySelector(".board-canvas").addEventListener("click", event => {' +
    'if (!event.target.matches(".js-open-empty-add-list,.js-add-list-here")) return;' +
    'listCalls.push(event.target.className.split(" ")[0]);' +
    'event.currentTarget.innerHTML = \'<form class="js-add-list-inline"><textarea></textarea></form>\';' +
    '});</script>' +
    '<script type="module" src="/' + tools + '"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
  headless: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP acde.local 127.0.0.1:' + server.address().port]
});
try {
  const page = await browser.newPage({ locale: 'en-US' });
  const control = page.getByRole('button', { name: 'Open board in a new window' });
  const addList = page.getByRole('button', { name: 'Add list', exact: true });
  await page.goto('http://acde.local' + board + '#checklist');
  await control.waitFor({ timeout: 4000 });
  await addList.click({ timeout: 4000 });
  assert.equal(await page.locator('.js-add-list-inline textarea:focus').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.listCalls), ['js-open-empty-add-list']);
  await page.locator('.board-canvas').evaluate(canvas => {
    canvas.innerHTML = '<a class="js-add-list-here">+</a><a class="js-add-list-here last">+</a>';
    canvas.lastElementChild.addEventListener('click', () => window.listCalls.push('last'));
  });
  await addList.focus();
  await addList.press('Space');
  assert.equal(await page.locator('.js-add-list-inline textarea:focus').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.listCalls), ['js-open-empty-add-list', 'last', 'js-add-list-here']);
  await page.locator('.board-canvas').evaluate(canvas => canvas.replaceChildren());
  await addList.waitFor({ state: 'detached' });
  await control.focus();
  await control.press('Enter');
  await page.waitForFunction(() => window.openCalls.length === 1);
  assert.deepEqual(await page.evaluate(() => window.openCalls), [
    ['wekan', { kind: 'open-board', path: board }, { newWindow: true, path: board }]
  ]);

  // Simulate a route change before Blaze has replaced its old toolbar.
  await page.evaluate(() => history.replaceState(null, '', '/search?next=https://other.invalid'));
  await control.click();
  assert.equal(await page.evaluate(() => window.openCalls.length), 1);
  await page.evaluate(path => {
    window.boardRequest({ kind: 'open-board', path: '//other.invalid/b/id/board' });
    window.boardRequest({ kind: 'open-board', path: '/b/id/board#unrequested' });
    window.boardRequest({ kind: 'open-board', path });
  }, board);
  assert.deepEqual(await page.evaluate(() => window.routeCalls), [board]);

  // Native controls never become available in a regular browser.
  await page.goto('http://acde.local' + board + '&browser=1');
  await page.waitForLoadState('load');
  assert.equal(await control.count(), 0);
  await addList.click({ timeout: 4000 });
  assert.equal(await page.locator('.js-add-list-inline textarea:focus').count(), 1);
  await page.goto('http://acde.local' + board + '&chinese=1');
  await page.getByRole('button', { name: '添加列表', exact: true }).click({ timeout: 4000 });
  assert.equal(await page.locator('.js-add-list-inline textarea:focus').count(), 1);
  console.log('PASS real mouse and keyboard activate the original list composer for editable boards');
  console.log('PASS accessible native board window button, exact self-open route and browser isolation');
} finally {
  await browser.close();
  server.close();
}
