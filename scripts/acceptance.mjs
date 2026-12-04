import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { concurrentComments, details, revisit } from './card-details.mjs';
import { checkBoardTools } from './board-tools.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const origin = process.env.WEKAN_TEST_URL || 'http://acde.local';
const run = process.env.WEKAN_ROUND || String(Date.now());
const firstRun = process.env.WEKAN_FIRST_ROUND;
const username = 'board' + (firstRun || run);
const password = 'Wk!' + (firstRun || run) + 'Testing29';
const output = process.env.WEKAN_RESULTS || 'test-results';
const boardTheme = 'wisteria';
const mode = process.env.WEKAN_TEST_MODE || 'create';
assert.ok(['create','details','repeat','reopen','restore'].includes(mode), 'Unknown browser acceptance mode: ' + mode);
assert.ok(firstRun || !['repeat','restore'].includes(mode), mode + ' requires WEKAN_FIRST_ROUND');
await mkdir(output, {recursive:true});
const report = output + '/round-' + run + '.json';
const firstPass = firstRun && JSON.parse(await readFile(output + '/round-' + firstRun + '.json','utf8'));
const results = ['create','repeat'].includes(mode) ? {account:username} : JSON.parse(await readFile(report,'utf8'));
const browser = await chromium.launch({
  executablePath:process.env.CHROME_BIN || undefined, headless:true,
  args: ['--no-proxy-server','--disable-gpu', ...(process.env.WEKAN_PREVIEW_PORT ? ['--host-resolver-rules=MAP acde.local 127.0.0.1:' + process.env.WEKAN_PREVIEW_PORT] : [])]
});
const runtimeIssues = [];
async function openContext() {
  const session = await browser.newContext({ viewport:{width:1440,height:960},locale:'en-US' });
  await session.route('**/*', route => {
    const target = new URL(route.request().url());
    if (['http:', 'https:'].includes(target.protocol) && target.origin !== origin) return route.abort();
    return route.continue();
  });
  session.on('page', page => {
    page.setDefaultTimeout(16000);
    page.on('pageerror', error => runtimeIssues.push({url:page.url(),error:String(error)}));
    page.on('crash', () => runtimeIssues.push({url:page.url(),error:'Page crashed'}));
  });
  return session;
}
const context = await openContext();
const a = await context.newPage();
const savedTheme = page => page.locator('.board-wrapper.board-color-' + boardTheme);
let step = 'open the sign-in form';
async function register(page, name, secret) {
  await page.locator('#at-signUp').click();
  await page.locator('#at-field-username').fill(name);
  const email = page.locator('#at-field-email');
  if (await email.isVisible()) await email.fill(name + '@example.invalid');
  await page.locator('#at-field-password').fill(secret);
  const confirm = page.locator('#at-field-password_again');
  if (await confirm.isVisible()) await confirm.fill(secret);
  await page.locator('#at-btn').click();
  await page.locator('.js-add-board:visible').first().waitFor({timeout:45000});
}
async function createBoard() {
  const addBoard = a.locator('.js-add-board:visible').first().getByRole('button');
  await addBoard.focus();
  await addBoard.press('Space');
  await a.locator('.js-new-board-title').fill('Offline ' + run);
  await a.locator('form:has(.js-new-board-title) [type=submit]').click();
  await a.locator('.board-canvas').waitFor({timeout:45000});
  return a.url();
}
async function verifySaved(state, id) {
  assert.equal(await revisit(a, state, id),state.attachmentSHA256);
  const savedLabel = a.locator('.js-minicard',{hasText:'Tool check '+id})
    .locator('.minicard-labels [title='+JSON.stringify('Release '+id)+']');
  await savedLabel.waitFor();
  await savedTheme(a).waitFor();
}
async function dragCard(page, card, targetList) {
  await card.scrollIntoViewIfNeeded();
  const handle = card.locator('.handle:visible').first();
  const source = await (await handle.count() ? handle : card.locator('.minicard-title-text:visible').first()).boundingBox();
  const targetCards = targetList.locator('.js-minicards');
  const control = await targetCards.locator('.js-minicard').last().boundingBox();
  const composer = await targetCards.locator('.js-card-composer:visible').last().boundingBox();
  const container = await targetCards.boundingBox();
  assert.ok(source && control && composer && container, 'Expected both cards and the destination list body');

  const start = { x:source.x+source.width/2, y:source.y+source.height/2 };
  const gapStart = control.y+control.height;
  const gapEnd = Math.min(composer.y,container.y+container.height);
  assert.ok(gapEnd>gapStart,'Expected a drop gap below the destination card');
  const drop = { x:container.x+container.width/2, y:(gapStart+gapEnd)/2 };
  assert.ok(await targetCards.evaluate((node, point) => {
    const hit = document.elementFromPoint(point.x,point.y);
    return node.contains(hit) && !hit.closest('.js-minicard');
  },drop),'The drop point must hit the destination list below the existing card');

  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x,start.y+12,{steps:6});
    await page.locator('.board-canvas .ui-sortable-helper').waitFor({timeout:5000});
    await page.mouse.move(drop.x,drop.y,{steps:28});
    await targetCards.locator('.minicard-wrapper.placeholder:not(.card-drop-preview)').waitFor({timeout:5000});
  } finally {
    await page.mouse.up();
  }
  return drop.x>start.x ? 'right' : 'left';
}
async function exerciseBoard(boardURL) {
  step = 'create lists and a comparison card';
  async function addList(name) {
    const dialog = a.locator('.js-add-list-inline:visible');
    if (!await dialog.count()) {
      const button = a.getByRole('button', {name:'Add list', exact:true});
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
  step = 'create a card and drag it across lists in two windows';
  const b = await context.newPage();
  await b.goto(boardURL);
  await list(b,done).locator('.js-minicard',{hasText:'Control ' + run}).waitFor({timeout:45000});
  let polls = 0;
  b.on('request', req => { if (/\/sockjs\/.*\/xhr/.test(req.url())) polls++; });
  await addCard(todo,subject);
  await list(b,todo).locator('.js-minicard',{hasText:subject}).waitFor({timeout:30000});
  results.liveCreate = true;
  const subjectIn = (page, name) => list(page,name)
    .locator('.js-minicard:not(.placeholder,.ui-sortable-helper)',{hasText:subject});
  step = 'drag the new card into the destination list';
  results.dragDirection = await dragCard(a,subjectIn(a,todo),list(a,done));
  step = 'verify the move in the dragging window';
  await subjectIn(a,done).waitFor({timeout:30000});
  await subjectIn(a,todo).waitFor({state:'detached',timeout:30000});
  step = 'verify the move in the observing window';
  await subjectIn(b,done).waitFor({timeout:30000});
  await subjectIn(b,todo).waitFor({state:'detached',timeout:30000});
  results.liveDrag = true;
  results.polls = polls;
  assert.ok(polls > 0,'Second window must receive real SockJS requests');
  await a.reload();
  await list(a,done).locator('.js-minicard',{hasText:subject}).waitFor({timeout:45000});
  results.reload = true;
  await a.screenshot({path:output+'/board-'+run+'.png'});
  step = 'set card details, upload an attachment and cycle the label filter';
  await details(a, results, run);
  step = 'check the board action handlers';
  await checkBoardTools(a,b,results,run);
  step = 'check the saved board theme';
  await a.goto(boardURL);
  await a.locator('.board-wrapper').waitFor();
  if (mode === 'create') {
    assert.equal(await savedTheme(a).count(),0,'A fresh board must have a different theme');
    await a.locator('.js-toggle-page-sidebar:visible').click();
    await a.locator('.js-open-board-menu:visible').click();
    await a.locator('.js-change-board-color:visible').click();
    await a.locator('.js-select-theme[data-color='+JSON.stringify(boardTheme)+']:visible').click();
  }
  await savedTheme(a).waitFor();
  await savedTheme(b).waitFor({timeout:30000});
  results.boardTheme = boardTheme;
  step = 'post comments concurrently in both windows';
  await concurrentComments(a,b,results,run);
}

try {
  if (mode === 'repeat') {
    step = 'repeat registration in a separate browser session';
    const signup = await openContext();
    const page = await signup.newPage();
    await page.goto(origin);
    await page.locator('#at-signUp').waitFor({timeout:150000});
    const name = 'board' + run;
    assert.notEqual(name,username);
    await register(page, name, 'Wk!' + run + 'Testing29');
    await signup.close();
    results.repeatRegistration = true;
  }
  step = 'open the sign-in form';
  await a.goto(origin);
  await a.locator('#at-signUp').waitFor({timeout:150000});
  if (mode === 'create') {
    step = 'register the original account';
    await register(a, username, password);
    results.registration = true;
  } else {
    step = 'log in with the original account password';
    await a.locator('#at-field-username_and_email').fill(username);
    await a.locator('#at-field-password').fill(password);
    await a.locator('#at-btn').click();
    await a.locator('.js-add-board:visible').first().waitFor({timeout:45000});
    results.passwordLogin = true;
  }
  if (mode === 'create' || mode === 'repeat') {
    step = 'create a named board';
    results.createdBoardURL = await createBoard();
    results.boardURL = results.createdBoardURL;
    if (firstPass) {
      step = 'open the first pass board and verify its retained data and theme';
      assert.equal(firstPass.account,username);
      assert.notEqual(results.createdBoardURL,firstPass.boardURL);
      await verifySaved(firstPass,firstRun);
      results.firstPassRetainedBeforeRepeat = true;
      results.boardURL = firstPass.boardURL;
      await a.goto(results.boardURL);
    }
    await exerciseBoard(results.boardURL);
  } else if (mode === 'details') {
    await details(a, results, run);
  } else {
    step = 'read back the created board, moved card, details, attachment and theme';
    if (firstPass) {
      assert.equal(results.boardURL,firstPass.boardURL);
      await a.goto(results.createdBoardURL);
      await a.locator('.board-canvas').waitFor({timeout:45000});
      await verifySaved(firstPass,firstRun);
    }
    await verifySaved(results,run);
    if (mode === 'reopen') {
      results.boardThemeAfterRestart = boardTheme;
      results.afterRestart = true;
      if (firstPass) results.firstPassRetainedAfterRestart = true;
    } else {
      results.coldBackupRestoredBothPasses = true;
    }
  }
  assert.deepEqual(runtimeIssues,[],'Unhandled renderer errors or crashes during ' + mode);
  console.log(JSON.stringify(results));
} catch (e) {
  results.failure = {mode,step,error:String(e),runtimeIssues};
  console.error('Browser acceptance failed during ' + mode + ': ' + step);
  const pages = browser.contexts().flatMap(session => session.pages());
  await Promise.allSettled(pages.map(async (page, index) => {
    const filename = output+'/failure-'+run+'-'+mode+'-window-'+(index+1);
    await Promise.allSettled([
      page.screenshot({path:filename+'.png',timeout:5000}),
      page.locator('body').innerText({timeout:5000}).then(body => writeFile(filename+'.txt',body.slice(0,3000)))
    ]);
  }));
  throw e;
} finally {
  try {
    await writeFile(report,JSON.stringify(results,null,2)+'\n');
  } finally {
    await browser.close();
  }
}
