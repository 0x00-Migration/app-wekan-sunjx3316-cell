import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const moduleSource = await readFile(new URL('../public/wekan-tools.mjs', import.meta.url), 'utf8');
const png = await readFile(new URL('./fixtures/board-proof.png', import.meta.url));
const files = new Map([
  ['/native-tools.mjs', moduleSource.replace("'acde:open'", "'/native-open.mjs'").replace("'acde:window'", "'/native-window.mjs'")],
  ['/browser-tools.mjs', moduleSource],
  ['/native-open.mjs', 'export async function open(...args) { window.openCalls.push(args); }'],
  ['/native-window.mjs', 'export const window = { id:17, on(name, callback) { globalThis.boardRequest = callback; } };']
]);
const board = '/b/an-existing-board/retained-board?view=swimlanes';
const labelPopupNames = ['cardLabelsPopup', 'createLabelPopup'];
const cardControls = [
  ['card-label add-label js-add-labels', 'Labels'],
  ['js-due-date', 'Due'],
  ['js-add-attachment', 'Add attachment'],
  ['add-checklist-item', 'Add checklist item']
];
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
  res.end('<!doctype html><html lang="' + lang + '"><head><style>' +
    '.js-pop-over { position:absolute; width:380px; height:800px; z-index:99999; background:white }' +
    '.checklist-fixture { width:330px; height:180px; overflow:auto }' +
    '.checklist-fixture .add-checklist-top { padding-inline:20px }' +
    '</style></head><body><script>window.openCalls = []; window.routeCalls = []; ' +
    'window.Package = {"ostrio:flow-router-extra": {FlowRouter: {go(path) { window.routeCalls.push(path); } } } };</script>' +
    '<section class="board-header-controls"><h2>Retained board</h2></section>' +
    '<main class="board-canvas"><a class="js-open-empty-add-list" title="Add List">+</a></main>' +
    '<section class="card-details nodragscroll">' +
    [...cardControls, ['js-card-drag-handle', 'Drag']].map(([classes, title]) =>
      '<a class="' + classes + '" title="' + title + '" style="display:inline-block;padding:8px">' +
      '<i class="fa fa-plus" style="display:block;width:20px;text-align:center">+</i></a>').join('') +
    '</section><script>window.cardClicks = []; window.cardShortcuts = 0;' +
    'document.addEventListener("keydown", event => { if (event.key === " ") cardShortcuts++; });' +
    'document.querySelector(".card-details").addEventListener("click", event => {' +
    'const anchor = event.target.closest("a");' +
    'if (anchor) cardClicks.push([anchor.title, event.target.tagName, event.isTrusted]);' +
    '});</script>' +
    '<section class="card-details checklist-fixture nodragscroll"><div style="height:260px"></div>' +
    '<div class="checklists-title"><h3 class="card-details-item-title">' +
    '<div class="js-inlined-form-wrapper" style="display:contents">' +
    '<a class="add-checklist-top js-open-inlined-form" title="Add checklist"><i class="fa fa-plus">+</i></a>' +
    '</div></h3></div><div style="height:250px"></div></section>' +
    '<script>document.querySelector(".checklist-fixture").addEventListener("click", event => {' +
    'const opener = event.target.closest(".add-checklist-top"); if (!opener) return;' +
    'cardClicks.push([opener.title, event.target.tagName, event.isTrusted]);' +
    'const form = document.createElement("form"); form.className = "js-add-checklist";' +
    'form.appendChild(document.createElement("textarea")); opener.replaceWith(form); form.firstChild.focus();' +
    '});</script>' +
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
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 648 } });
  const control = page.getByRole('button', { name: 'Open board in a new window' });
  const addList = page.getByRole('button', { name: 'Add list', exact: true });
  const popup = page.locator('.js-pop-over');
  const showCardPopup = (name, opener) => page.evaluate(({name, opener}) => {
    document.querySelector('.card-details ' + opener).classList.add('is-active');
    const node = document.createElement('div');
    node.className = 'js-pop-over';
    node.dataset.popup = name;
    node.style.cssText = 'left:1200px;top:610px';
    node.textContent = 'Original popup';
    document.body.appendChild(node);
  }, {name, opener});
  const popupPosition = () => popup.evaluate(node => getComputedStyle(node).position);
  const assertForeground = async () => {
    assert.equal(await popupPosition(), 'fixed');
    const { x, y, width, height } = await popup.boundingBox();
    assert.ok(x >= 12 && y >= 12 && x + width <= 1268 && y + height <= 636);
    assert.equal(await popup.evaluate(node => node.contains(document.elementFromPoint(640, 40))), true);
  };
  await page.goto('http://acde.local' + board + '#checklist');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.className = 'js-attach-file';
    input.multiple = true;
    document.querySelector('.card-details').appendChild(input);
    window.attachmentChanges = [];
    input.addEventListener('change', () => {
      window.attachmentChanges.push(Array.from(input.files, file => ({
        name: file.name, type: file.type, size: file.size,
      })));
    });
  });
  await page.locator('input.js-attach-file').setInputFiles([
    {name: 'review.png', mimeType: 'application/octet-stream', buffer: png},
    {name: 'notes.png', mimeType: 'application/octet-stream', buffer: Buffer.from('plain text')},
  ]);
  await page.waitForFunction(() => window.attachmentChanges.length > 0);
  assert.deepEqual(await page.evaluate(() => window.attachmentChanges), [[
    {name: 'review.png', type: 'image/png', size: png.length},
    {name: 'notes.png', type: 'application/octet-stream', size: 10},
  ]]);
  await control.waitFor({ timeout: 4000 });
  for (const [, name] of cardControls) {
    const anchor = page.getByRole('button', { name, exact: true });
    const mark = anchor.locator('i');
    const bounds = await mark.boundingBox({ timeout: 4000 });
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    assert.deepEqual(await page.evaluate(() => window.cardClicks.at(-1)), [name, 'A', true]);
    assert.equal(await anchor.evaluate(node => document.activeElement === node), true);
    await anchor.press('Space');
    assert.deepEqual(await page.evaluate(() => window.cardClicks.at(-1)), [name, 'A', false]);
  }
  assert.equal(await page.evaluate(() => window.cardClicks.length), cardControls.length * 2);
  assert.equal(await page.evaluate(() => window.cardShortcuts), 0);
  await page.locator('.js-card-drag-handle i').click();
  assert.deepEqual(await page.evaluate(() => window.cardClicks.at(-1)), ['Drag', 'I', true]);
  const checklist = page.locator('.checklist-fixture');
  const addChecklist = checklist.getByRole('button', { name: 'Add checklist', exact: true });
  await checklist.evaluate(card => { card.scrollTop = 240; });
  assert.equal(await checklist.evaluate(card => card.scrollTop), 240);
  assert.equal(await addChecklist.evaluate(node => getComputedStyle(node.parentElement).display), 'contents');
  assert.equal(await addChecklist.evaluate(node => getComputedStyle(node).display), 'inline-block');
  const target = await addChecklist.locator('i').boundingBox();
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  assert.deepEqual(await page.evaluate(() => window.cardClicks.at(-1)), ['Add checklist', 'A', true]);
  assert.equal(await checklist.locator('form.js-add-checklist textarea:focus').count(), 1);
  await showCardPopup('cardLabelsPopup', '.js-add-labels');
  for (const name of labelPopupNames) {
    await popup.evaluate((node, name) => node.dataset.popup = name, name);
    await assertForeground();
  }
  // Original drag positioning uses important inline offsets.
  await popup.evaluate(node => node.style.setProperty('left', '96px', 'important'));
  assert.equal((await popup.boundingBox()).x, 96);
  await page.locator('.card-details .js-add-labels').evaluate(node => node.classList.remove('is-active'));
  assert.equal(await popupPosition(), 'absolute');
  await popup.evaluate(node => node.remove());
  await showCardPopup('cardAttachmentsPopup', '.js-add-attachment');
  await assertForeground();
  await popup.evaluate(node => node.dataset.popup = 'createLabelPopup');
  assert.equal(await popupPosition(), 'absolute');
  await popup.evaluate(node => node.dataset.popup = 'cardAttachmentsPopup');
  await page.locator('.card-details .js-add-attachment').evaluate(node => document.body.appendChild(node));
  assert.equal(await popupPosition(), 'absolute');
  await popup.evaluate(node => node.remove());
  await addList.click({ timeout: 4000 });
  assert.equal(await page.locator('.js-add-list-inline textarea:focus').count(), 1);
  console.log('PASS trusted clicks hit the original card detail controls and preserve the drag handle');
  console.log('PASS a trusted click opens the focused checklist form in a scrolled card through a display:contents wrapper');
  console.log('PASS original native card label and upload popups fit the viewport and accept original drag offsets');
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
    ['wekan', { kind: 'open-board', path: board }, { parent:17, newWindow:true, size:[1280,800], path:board }]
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
  await page.evaluate(() => {
    const panel = document.createElement('section');
    panel.className = 'card-details';
    panel.innerHTML = '<details open class="card-details-list-picker"><summary>Inbox</summary><button role="option" data-list-id="done" aria-selected="false">Done</button></details>';
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.target.getAttribute('role') !== 'option') return;
      event.preventDefault();
      setTimeout(() => {
        panel.innerHTML = '<details class="card-details-list-picker"><summary>Done</summary><button role="option" data-list-id="done" aria-selected="true">Done</button></details>';
      }, 120);
    });
    document.body.append(panel);
  });
  await page.getByRole('option', { name: 'Done' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('.card-details-list-picker:not([open]) summary:focus').waitFor({ timeout: 3500 });
  await page.locator('.card-details-list-picker').evaluate(node => node.parentElement.remove());
  console.log('PASS keyboard list move restores focus after the original picker is replaced');
  await page.evaluate(() => {
    history.pushState(null, '', '/b/example/retained-board/card-42');
    const panel = document.createElement('section');
    panel.className = 'card-details';
    panel.innerHTML = '<details open class="card-details-list-picker"><summary>Inbox</summary><button role="option" data-list-id="done">Done</button></details>';
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.target.getAttribute('role') !== 'option') return;
      event.preventDefault();
      setTimeout(() => {
        const list = document.createElement('div');
        list.id = 'js-list-done';
        list.innerHTML = '<div class="js-minicard" tabindex="0" data-card-id="card-42">Moved card</div>';
        document.body.append(list);
        panel.remove();
        history.replaceState(null, '', '/b/example/retained-board');
      }, 120);
    });
    document.body.append(panel);
  });
  await page.getByRole('option', { name: 'Done' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('#js-list-done .js-minicard:focus').waitFor({ timeout: 3500 });
  await page.locator('#js-list-done').evaluate(node => node.remove());
  console.log('PASS keyboard list move focuses the same card when the details close');
  assert.equal(await addChecklist.evaluate(node => getComputedStyle(node).display), 'inline');
  await showCardPopup('cardLabelsPopup', '.js-add-labels');
  assert.equal(await popupPosition(), 'absolute');
  await popup.evaluate(node => node.remove());
  await showCardPopup('cardAttachmentsPopup', '.js-add-attachment');
  assert.equal(await popupPosition(), 'absolute');
  await popup.evaluate(node => node.remove());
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
