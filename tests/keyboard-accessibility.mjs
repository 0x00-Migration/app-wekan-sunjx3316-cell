import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const origin = process.env.WEKAN_TEST_URL || 'http://acde.local';
const run = Date.now().toString(36) + randomBytes(3).toString('hex');
const output = process.env.WEKAN_RESULTS || path.join('test-results', 'keyboard-' + run);
const results = {};
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
  headless: true,
  args: ['--no-proxy-server', '--disable-gpu', ...(process.env.WEKAN_PREVIEW_PORT
    ? ['--host-resolver-rules=MAP acde.local 127.0.0.1:' + process.env.WEKAN_PREVIEW_PORT] : [])],
});

async function account(prefix) {
  const context = await browser.newContext({ locale: 'en-US', viewport: {width:1440,height:960} });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(90000);
  await page.goto(origin+'/__wekan/status');
  await page.waitForFunction(async()=>{
    const status=await (await fetch('/__wekan/status',{cache:'no-store'})).json();
    if(status.phase==='failed')throw new Error(status.message || 'WeKan startup failed');
    return status.phase==='ready';
  },undefined,{timeout:420000,polling:600});
  await page.goto(origin,{waitUntil:'domcontentloaded'});
  await page.locator('#at-signUp').waitFor({timeout:150000});
  await page.locator('#at-signUp').click();
  const name = prefix + run;
  const password = 'K!' + randomBytes(16).toString('hex') + 'Aa7';
  await page.locator('#at-field-username').fill(name);
  const email = page.locator('#at-field-email');
  if (await email.isVisible()) await email.fill(name + '@example.invalid');
  await page.locator('#at-field-password').fill(password);
  const confirmation=page.locator('#at-field-password_again');
  if (await confirmation.isVisible()) await confirmation.fill(password);
  await page.locator('#at-btn').click();
  await page.locator('.js-add-board:visible').first().waitFor({timeout:45000});
  console.log('Registered isolated',prefix,'account');
  return page;
}

function list(page, name) {
  return page.locator('.js-list').filter({has:page.locator('.list-header-name').filter({hasText:name})});
}
function card(page, column, title) {
  return list(page, column).locator('.js-minicard').filter({has:page.getByText(title,{exact:true})});
}
async function focus(locator) {
  await locator.waitFor();
  await locator.focus();
  const evidence = await locator.evaluate(el => ({
    focused: document.activeElement === el,
    element: el.outerHTML.slice(0, 220),
    active: document.activeElement?.outerHTML.slice(0, 220),
  }));
  assert.ok(evidence.focused, `Control did not receive focus: ${JSON.stringify(evidence)}`);
}
async function tabTo(page, locator) {
  await focus(locator);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.equal(await locator.evaluate(el => document.activeElement === el), true, 'Control was skipped by Tab');
}
async function check(name, fn) {
  try {
    await fn();
    results[name] = 'passed';
    console.log('PASS', name);
    return true;
  } catch (error) {
    results[name] = {error: String(error.message).split('\n').slice(0,4).join(' ')};
    console.error('FAIL', name, results[name].error);
    return false;
  }
}
async function addList(page, name) {
  const form=page.locator('.js-add-list-inline:visible');
  if (!await form.count()) {
    const trigger=page.locator('.js-open-empty-add-list:visible,.js-add-list-here:visible').last();
    await focus(trigger);
    await page.keyboard.press('Enter');
  }
  await form.locator('textarea').fill(name);
  await form.locator('[type=submit]').click();
  await page.locator('.list-header-name').filter({hasText:name}).waitFor();
  // WeKan keeps its list composer open for entering successive lists.
  // Dismiss that active editor before tabbing to a different control.
  if (await form.isVisible()) {
    await form.locator('textarea').press('Escape');
    await form.waitFor({state:'hidden'});
  }
}
async function addCard(page, column, title, key) {
  const root=list(page,column);
  const previous=await card(page,column,title).count();
  const button=root.locator('.js-card-composer:visible').last();
  await focus(button);
  await page.keyboard.press(key);
  const field=root.locator('.js-card-title:visible');
  await field.waitFor();
  await field.fill(title);
  await root.locator('form:has(.js-card-title:visible) button[type=submit]').click();
  await card(page,column,title).nth(previous).waitFor();
  await field.waitFor({state:'hidden'});
}
async function state(page) {
  return page.locator('.js-list:visible').evaluateAll(columns => columns.map(column => ({
    list:column.querySelector('.list-header-name').textContent.trim(),
    cards:[...column.querySelectorAll('.js-minicard')].map(card=>({
      id:card.getAttribute('data-card-id'), title:card.querySelector('.minicard-title-text').textContent.trim()
    })),
  })));
}
async function invoke(page,name,args) {
  return page.evaluate(async ({name,args}) => (await import('/wekan-tools.mjs')).invoke(name,args),{name,args});
}
try {
  const owner=await account('keyowner');
  const add=owner.locator('.js-add-board:visible').first().locator('a').first();
  const keyboardBoard=await check('keyboardOpenBoardForm',async()=>{
    assert.equal(await add.getAttribute('role'),'button',await add.evaluate(el=>el.outerHTML.slice(0,360)));
    await tabTo(owner,add);
    await owner.keyboard.press('Space');
    await owner.locator('.js-new-board-title').waitFor({timeout:6000});
  });
  if (!keyboardBoard) await add.click();
  const title=owner.locator('.js-new-board-title');
  await title.waitFor();
  assert.equal(await title.evaluate(el=>document.activeElement===el),true,'Create board did not focus its title');
  await title.fill('Keyboard ' + run);
  const form=owner.locator('form:has(.js-new-board-title)');
  await form.locator('.js-change-visibility').click();
  await form.locator('.js-select-visibility:has(.fa-users)').click();
  await form.locator('[type=submit]').click();
  await owner.locator('.board-canvas').waitFor();
  const boardURL=owner.url();
  const left='Inbox '+run, right='Done '+run, subject='键盘卡 '+run;
  await addList(owner,left);
  await addList(owner,right);
  await addCard(owner,left,subject,'Space');
  results.keyboardCreation='passed';
  console.log('PASS keyboard board, list and card creation');

  const mini=card(owner,left,subject);
  const miniTitle=mini.locator('.minicard-title-text');
  const details=owner.locator('.card-details:visible').last();
  const opened=await check('keyboardOpenCard', async()=>{
    await tabTo(owner,mini);
    await owner.keyboard.press('Enter');
    await details.locator('.card-details-title').getByText(subject,{exact:true}).waitFor({timeout:6000});
  });
  if(!opened) await miniTitle.click(); // Continue testing the list picker independently.
  await details.waitFor();
  const picker=details.locator('.card-details-list-picker');
  const summary=picker.locator('summary');
  const navigated=await check('keyboardListPickerNavigation',async()=>{
    await picker.waitFor({timeout:6000});
    assert.ok(await summary.getAttribute('aria-label'),'The list picker has no accessible name');
    await focus(summary);
    await owner.keyboard.press('Space');
    assert.equal(await picker.evaluate(el=>el.open),true);
    await owner.keyboard.press('End');
    const destination=picker.getByRole('option',{name:right,exact:true});
    assert.equal(await destination.evaluate(el=>document.activeElement===el),true,'End did not focus the final list');
    await owner.keyboard.press('Escape');
    await details.locator('.card-details-list-picker:not([open]) summary:focus').waitFor({timeout:6000});
  });
  await check('keyboardMoveAndFocus',async()=>{
    if (!navigated) {
      if (!await details.isVisible()) await miniTitle.click();
      await focus(summary);
    }
    await owner.keyboard.press('Enter');
    await owner.keyboard.press('End');
    await owner.keyboard.press('Space');
    await card(owner,right,subject).waitFor();
    await card(owner,left,subject).waitFor({state:'detached'});
    // Leave focus on the picker, or on the actual moved card if WeKan closed its details.
    try {
      const focusedPicker=details.locator('.card-details-list-picker:not([open]) summary:focus');
      const focusedCard=card(owner,right,subject).and(owner.locator(':focus'));
      await focusedPicker.or(focusedCard).waitFor({timeout:12000});
    } catch (error) {
      console.error('Focus after keyboard move:', await owner.evaluate(() => ({
        active: document.activeElement?.outerHTML.slice(0, 280),
        pickers: [...document.querySelectorAll('.card-details-list-picker')].map(node => ({
          open: node.open,
          summary: node.querySelector('summary')?.textContent.trim(),
          selected: node.querySelector('[aria-selected="true"]')?.textContent.trim(),
        })),
      })));
      throw error;
    }
  });
  await owner.goto(boardURL,{waitUntil:'domcontentloaded'});
  await owner.getByText(subject,{exact:true}).first().waitFor();
  const moved=Boolean(await card(owner,right,subject).count());
  const repeated='同名源', occupied='同名目标';
  await addCard(owner,left,repeated,'Enter');
  await addCard(owner,left,repeated,'Space');
  await addCard(owner,left,occupied,'Enter');
  await addCard(owner,right,occupied,'Enter');
  const expected=await state(owner);
  const repeatedIds=expected.find(column=>column.list===left).cards.filter(card=>card.title===repeated).map(card=>card.id);
  assert.equal(repeatedIds.length,2);
  assert.ok(repeatedIds.every(Boolean) && new Set(repeatedIds).size===2,'Fixture needs two distinct persisted card IDs');
  for(const key of ['Enter','Space']){
    await check('compactList'+key,async()=>{
      const compact=await owner.context().newPage();
      try{
        await compact.setViewportSize({width:720,height:900});
        await compact.goto(boardURL,{waitUntil:'domcontentloaded',timeout:90000});
        const entry=compact.locator('a.mini-list.js-select-list').filter({has:compact.locator('.list-header-name').filter({hasText:left})});
        const labelledEntry=entry.and(compact.getByRole('button',{name:left,exact:true}));
        await labelledEntry.waitFor({timeout:30000});
        await tabTo(compact,entry);
        await compact.keyboard.press(key);
        const compactCard=card(compact,left,repeated).first();
        await compactCard.waitFor({timeout:6000});
        await tabTo(compact,compactCard);
        await compact.keyboard.press('Enter');
        await compact.locator('.card-details:visible .card-details-title').getByText(repeated,{exact:true}).waitFor({timeout:6000});
      }finally{await compact.close();}
    });
  }
  await check('ambiguousTitlesDoNotMutate',async()=>{
    for(const title of [repeated,occupied]){
      const response=await invoke(owner,'move_card',{from_list:left,to_list:right,title});
      assert.equal(response.error?.code,'ambiguous');
    }
    await owner.reload();
    await card(owner,left,repeated).nth(1).waitFor();
    assert.deepEqual(await state(owner),expected);
  });
  const reader=await account('keyreader');
  await reader.goto(boardURL,{waitUntil:'domcontentloaded'});
  await card(reader,left,repeated).nth(1).waitFor({timeout:30000});
  await check('readOnlyAccountDoesNotMutate',async()=>{
    assert.equal(await list(reader,left).locator('.js-card-composer:visible').count(),0);
    const created=await invoke(reader,'create_card',{list:left,title:'Should never be created'});
    assert.equal(created.error?.code,'unavailable');
    const from=moved ? right : left, to=moved ? left : right;
    const movedByReader=await invoke(reader,'move_card',{from_list:from,to_list:to,title:subject});
    assert.equal(movedByReader.error?.code,'unavailable');
    await owner.reload();
    await card(owner,left,repeated).nth(1).waitFor();
    assert.deepEqual(await state(owner),expected);
  });
  await check('compactListNameTracksRename',async()=>{
    const compact=await owner.context().newPage();
    try {
      await compact.setViewportSize({width:720,height:900});
      await compact.goto(boardURL,{waitUntil:'domcontentloaded'});
      const entries=compact.locator('a.mini-list.js-select-list');
      const original=entries.and(compact.getByRole('button',{name:left,exact:true}));
      await original.waitFor({timeout:30000});
      const originalId=await original.getAttribute('id');
      const heading=list(owner,left).locator('.list-header-name.js-open-inlined-form');
      await heading.click();
      const editor=owner.locator('.list-name-input:visible');
      const newName='Renamed '+run;
      await editor.fill(newName);
      await owner.locator('form:has(.list-name-input:visible) button[type=submit]').click();
      const renamed=entries.and(compact.getByRole('button',{name:newName,exact:true}));
      await renamed.waitFor({timeout:30000});
      assert.equal(await renamed.getAttribute('id'),originalId);
      assert.equal(await original.count(),0);
    } finally {
      await compact.close();
    }
  });
  if(Object.values(results).some(value=>value!=='passed')) process.exitCode=1;
} finally {
  await writeFile(path.join(output,'keyboard-accessibility.json'),JSON.stringify(results,null,2)+'\n');
  await browser.close();
}
