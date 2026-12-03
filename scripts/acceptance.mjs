import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { concurrentComments, details, revisit } from './card-details.mjs';
import { checkBoardTools } from './board-tools.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const origin = process.env.WEKAN_TEST_URL || 'http://acde.local';
const run = process.env.WEKAN_ROUND || String(Date.now());
const username = 'board' + run;
const password = 'Wk!' + run + 'Testing29';
const output = process.env.WEKAN_RESULTS || 'test-results';
const boardTheme = 'wisteria';
await mkdir(output, {recursive:true});
const browser = await chromium.launch({
  executablePath:process.env.CHROME_BIN || undefined, headless:true,
  args: ['--no-proxy-server','--disable-gpu', ...(process.env.WEKAN_PREVIEW_PORT ? ['--host-resolver-rules=MAP acde.local 127.0.0.1:' + process.env.WEKAN_PREVIEW_PORT] : [])]
});
const context = await browser.newContext({ viewport:{width:1440,height:960},locale:'en-US' });
await context.route('**/*', route => {
  const target = new URL(route.request().url());
  if (target.protocol === 'http:' || target.protocol === 'https:') {
    if (target.origin !== origin) return route.abort();
  }
  return route.continue();
});
const a = await context.newPage();
a.setDefaultTimeout(16000);
const mode = process.env.WEKAN_TEST_MODE || 'create';
const report = output + '/round-' + run + '.json';
const results = mode === 'create' ? {} : JSON.parse(await readFile(report,'utf8'));
async function snapshot() {
  console.log((await a.locator('body').innerText()).slice(0,850));
  console.log(await a.locator('input:visible,button:visible,textarea:visible').evaluateAll(nodes => nodes.slice(0,16).map(x => [x.id,x.name,x.className,x.textContent.trim().slice(0,45),x.placeholder])));
}
try {
  await a.goto(origin);
  await a.locator('#at-signUp').waitFor({timeout:150000});
  if (mode !== 'create') {
    await a.locator('#at-field-username_and_email').fill(username);
    await a.locator('#at-field-password').fill(password);
    await a.locator('#at-btn').click();
    await a.locator('.js-add-board:visible').first().waitFor({timeout:45000});
    results.passwordLogin = true;
    if (mode === 'details') await details(a, results, run);
    else {
      assert.equal(await revisit(a, results, run),results.attachmentSHA256);
      const savedLabel = a.locator('.js-minicard',{hasText:'Tool check '+run})
        .locator('.minicard-labels [title='+JSON.stringify('Release '+run)+']');
      await savedLabel.waitFor();
      await a.locator('.board-wrapper.board-color-'+boardTheme).waitFor();
      results.boardThemeAfterRestart = boardTheme;
      results.afterRestart = true;
    }
  } else {
  await a.locator('#at-signUp').click();
  await a.locator('#at-field-username').fill(username);
  if (await a.locator('#at-field-email').isVisible()) await a.locator('#at-field-email').fill(username + '@example.invalid');
  await a.locator('#at-field-password').fill(password);
  const confirm=a.locator('#at-field-password_again');
  if (await confirm.isVisible()) await confirm.fill(password);
  await a.locator('#at-btn').click();
  await a.locator('.js-add-board:visible').first().waitFor({timeout:45000});
  results.registration = true;
  const addBoard = a.locator('.js-add-board:visible').first().getByRole('button');
  await addBoard.focus();
  await addBoard.press('Space');
  const boardTitle = 'Offline ' + run;
  await a.locator('.js-new-board-title').fill(boardTitle);
  await a.locator('form:has(.js-new-board-title) [type=submit]').click();
  await a.locator('.board-canvas').waitFor({timeout:45000});
  const boardURL = a.url();
  results.boardURL = boardURL;
  async function addList(name) {
    const dialog = a.locator('.js-add-list-inline:visible');
    if (!await dialog.count()) {
      const button = a.locator('.js-open-empty-add-list:visible,.js-add-list-here:visible').last();
      await button.click();
    }
    await dialog.locator('textarea').fill(name);
    await dialog.locator('[type=submit]').click();
    await a.locator('.list-header-name').filter({hasText:name}).first().waitFor();
  }
  const todo = 'Inbox ' + run, done = 'Done ' + run, subject = 'Review ' + run;
  await addList(todo);
  await addList(done);
  const list = (page, name) => page.locator('.js-list').filter({has: page.locator('.list-header-name',{hasText:name})}).first();
  async function addCard(name, title) {
    const column = list(a, name);
    await column.locator('.js-card-composer:visible').last().click();
    await column.locator('.js-card-title:visible').fill(title);
    await column.locator('form:has(.js-card-title:visible) button[type=submit]').click();
    await column.locator('.js-minicard',{hasText:title}).waitFor();
    await a.keyboard.press('Escape');
  }
  await addCard(done,'Control ' + run);
  const b = await context.newPage();
  await b.goto(boardURL);
  await list(b,done).locator('.js-minicard',{hasText:'Control ' + run}).waitFor({timeout:45000});
  let polls = 0;
  b.on('request', req => { if (/\/sockjs\/.*\/xhr/.test(req.url())) polls++; });
  await addCard(todo,subject);
  await list(b,todo).locator('.js-minicard',{hasText:subject}).waitFor({timeout:30000});
  results.liveCreate = true;
  const card = list(a,todo).locator('.js-minicard',{hasText:subject});
  const handle = card.locator('.handle:visible').first();
  const from = await (await handle.count() ? handle : card.locator('.minicard-title-text:visible').first()).boundingBox();
  const to = await list(a,done).locator('.js-minicard').first().boundingBox();
  assert.ok(from && to);
  const sx = from.x + from.width/2, sy = from.y + from.height/2;
  const tx = to.x + to.width/2, ty = to.y + to.height - 6;
  await a.mouse.move(sx,sy);
  await a.mouse.down();
  await a.mouse.move(sx,sy+12,{steps:5});
  for (let n = 1; n <= 16; n++) {
    await a.mouse.move(sx + (tx-sx)*n/16,sy + (ty-sy)*n/16,{steps:2});
    await a.waitForTimeout(18);
  }
  await a.mouse.move(tx,ty+2,{steps:3});
  await a.waitForTimeout(90);
  await a.mouse.up();
  await list(b,done).locator('.js-minicard',{hasText:subject}).waitFor({timeout:30000});
  assert.equal(await list(b,todo).locator('.js-minicard',{hasText:subject}).count(),0);
  results.liveDrag = true;
  results.polls = polls;
  assert.ok(polls > 0,'Second window must receive real SockJS requests');
  await a.reload();
  await list(a,done).locator('.js-minicard',{hasText:subject}).waitFor({timeout:45000});
  results.reload = true;
  await a.screenshot({path:output+'/board-'+run+'.png'});
  await details(a, results, run);
  await checkBoardTools(a,b,results,run);
  await a.goto(boardURL);
  const savedTheme = page => page.locator('.board-wrapper.board-color-'+boardTheme);
  await a.locator('.board-wrapper').waitFor();
  assert.equal(await savedTheme(a).count(),0,'A fresh board must have a different theme');
  await a.locator('.js-toggle-page-sidebar:visible').click();
  await a.locator('.js-open-board-menu:visible').click();
  await a.locator('.js-change-board-color:visible').click();
  await a.locator('.js-select-theme[data-color='+JSON.stringify(boardTheme)+']:visible').click();
  await savedTheme(a).waitFor();
  await savedTheme(b).waitFor({timeout:30000});
  results.boardTheme = boardTheme;
  await concurrentComments(a,b,results,run);
  }
  console.log(JSON.stringify(results));
} catch (e) {
  await snapshot();
  await a.screenshot({path:output+'/failure-'+run+'.png'});
  throw e;
} finally {
  await writeFile(report,JSON.stringify(results,null,2));
  await browser.close();
}
