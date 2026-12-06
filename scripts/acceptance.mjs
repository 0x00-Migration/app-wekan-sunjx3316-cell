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
async function checkShortAccountForm(page) {
  await page.setViewportSize({width:1280,height:640});
  const reset = page.getByRole('link',{name:/forgot.*password/i});
  const controls = [['Sign In',page.locator('#at-btn')],['Forgot password',reset],['Register',page.locator('#at-signUp')]];
  // WeKan renders its language and registration links before the account
  // settings subscription mounts the password, reset, and submit controls.
  await page.locator('#at-field-password').waitFor({state:'visible',timeout:60000});
  await Promise.all(controls.map(([,control])=>control.waitFor({state:'visible',timeout:60000})));
  for (const [name,control] of controls) {
    const geometry = await control.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width/2,rect.y + rect.height/2);
      return {top:rect.top,bottom:rect.bottom,view:innerHeight,hits:hit === element || element.contains(hit)};
    });
    assert.ok(geometry.top>=0 && geometry.bottom<=geometry.view && geometry.hits,
      name + ' at 1280 × 640: ' + JSON.stringify(geometry));
  }
  await page.screenshot({path:output+'/short-account-form.png'});
  await reset.click();
  await page.locator('#at-field-email').waitFor();
  await page.goto(origin);
  await page.locator('#at-signUp').waitFor();
}
async function signIn(page) {
  await page.locator('#at-field-username_and_email').fill(username);
  await page.locator('#at-field-password').fill(password);
  await page.locator('#at-btn').click();
  await page.locator('.js-add-board:visible').first().waitFor({timeout:45000});
}
async function checkShortMemberMenu(page) {
  await page.locator('.js-open-header-member-menu').press('Enter');
  const menu = page.locator('.js-pop-over[data-popup="memberMenuPopup"]');
  const logout = menu.getByRole('button', {name:/^(?:log|sign) out$/i});
  await logout.waitFor();
  assert.equal(await logout.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight &&
      element.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2));
  }),true,'The original logout action must be reachable before scrolling the member menu');
  await page.screenshot({path:output+'/short-member-menu.png'});
  await logout.press('Enter');
  await page.locator('#at-field-password').waitFor({timeout:30000});
  await signIn(page);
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
  step = 'drag the new card onto the destination list in the first window';
  const card = list(a,todo).locator('.js-minicard',{hasText:subject});
  const handle = card.locator('.handle:visible').first();
  const grab = await handle.count() ? handle : card.locator('.minicard-title-text:visible').first();
  const destination = list(a,done).locator('.js-minicards');
  const realMovedCard = page => list(page,done).locator('.js-minicard:not(.placeholder)',{hasText:subject});
  await a.bringToFront();
  await destination.scrollIntoViewIfNeeded();
  await grab.hover();
  const from = await grab.boundingBox();
  assert.ok(from,'The card drag handle has no bounds');
  const sx = from.x + from.width/2, sy = from.y + from.height/2;
  await a.mouse.move(sx,sy);
  await a.mouse.down();
  try {
    await a.mouse.move(sx,sy+12,{steps:5});
    await a.locator('.js-minicard.ui-sortable-helper').filter({hasText:subject}).waitFor({timeout:5000});
    // Keep the pointer inside the card rows as it crosses into the destination.
    // Re-read the bounds after the drag has changed the layout.
    const to = await destination.boundingBox();
    assert.ok(to,'The destination list has no card area');
    const dropY = to.y + Math.min(to.height/2, 24);
    await a.mouse.move(sx,dropY,{steps:6});
    await a.mouse.move(to.x + to.width/2,dropY,{steps:24});
    await destination.locator('.ui-sortable-placeholder').waitFor({state:'attached',timeout:5000});
  } finally {
    await a.mouse.up();
  }
  await realMovedCard(a).waitFor({timeout:30000});
  assert.equal(await card.count(),0,'The original window still shows the card in the source list');
  step = 'observe the moved card in the second window without reloading';
  await realMovedCard(b).waitFor({timeout:30000});
  assert.equal(await list(b,todo).locator('.js-minicard',{hasText:subject}).count(),0);
  results.liveDrag = true;
  results.polls = polls;
  assert.ok(polls > 0,'Second window must receive real SockJS requests');
  await a.reload();
  await realMovedCard(a).waitFor({timeout:45000});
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
    step = 'use the original account controls in a 1280 × 640 window';
    await checkShortAccountForm(a);
    step = 'register the original account';
    await register(a, username, password);
    step = 'sign out and sign back in from Member Settings at 1280 × 640';
    await checkShortMemberMenu(a);
    await a.setViewportSize({width:1440,height:960});
    results.registration = true;
  } else {
    step = 'log in with the original account password';
    await signIn(a);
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
