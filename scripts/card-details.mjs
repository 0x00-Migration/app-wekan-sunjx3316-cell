import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
// The image spans multiple native IPC frames in each direction.
const png = await readFile(new URL('./fixtures/board-proof.png',import.meta.url));
const checksum = data => createHash('sha256').update(data).digest('hex');
function minicard(page, title) { return page.locator('.js-minicard').filter({hasText:title}).first(); }
async function ensureDownload(page, run) {
  const tile = page.locator('.attachment-item').filter({hasText:'proof-'+run+'.png'}).first();
  await tile.waitFor({timeout:45000});
  const link = await tile.locator('a.js-download').getAttribute('href');
  const thumbnail = tile.locator('img.attachment-thumbnail').first();
  await thumbnail.waitFor();
  await thumbnail.evaluate(img => img.decode());
  const body = await page.evaluate(async href => {
    const res = await fetch(href);
    if (!res.ok) throw new Error('Attachment download returned HTTP ' + res.status);
    return Array.from(new Uint8Array(await res.arrayBuffer()));
  },link);
  assert.equal(checksum(Buffer.from(body)),checksum(png));
  return checksum(png);
}
export async function revisit(page, state, run) {
  await page.goto(state.boardURL);
  const card = minicard(page,'Review '+run);
  await card.waitFor({timeout:45000});
  const title = await card.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," js-list ")][1]').locator('.list-header-name').innerText();
  assert.ok(title.includes('Done '+run));
  await card.locator('.minicard-title-text').first().click();
  await page.locator('.js-checklist').filter({hasText:'Verify '+run}).first().waitFor();
  await page.locator('.comment-text').filter({hasText:'Reviewed '+run}).first().waitFor();
  for (const name of ['A','B']) await page.locator('.comment-text').filter({hasText:'Commit '+name+' '+run}).first().waitFor();
  await page.locator('a.js-edit-date.card-date').first().waitFor();
  await page.locator('.card-details .card-label:not(.add-label):visible').first().waitFor();
  return ensureDownload(page, run);
}
export async function details(page, state, run) {
  await page.goto(state.boardURL);
  await minicard(page,'Review '+run).locator('.minicard-title-text').first().click();
  const card = page.locator('.card-details:visible').last();
  await card.locator('.js-add-labels:visible').first().click();
  const mark = 'Release ' + run;
  const choice = page.locator('.js-pop-over .js-select-label').filter({hasText:mark});
  if (!await choice.count()) {
    await page.locator('.js-pop-over .js-add-label').click();
    await page.locator('.create-label .js-label-name').fill(mark);
    await page.locator('.create-label [type=submit]').click();
    await page.locator('.create-label').waitFor({state:'hidden'});
    try { await choice.waitFor({timeout:2500}); }
    catch {
      if (!await page.locator('.js-pop-over .js-add-label').isVisible()) await card.locator('.js-add-labels:visible').first().click();
      await choice.waitFor();
    }
  }
  if (!(await choice.getAttribute('class')).includes('active')) await choice.click();
  await page.keyboard.press('Escape');
  await card.locator('.js-due-date:visible,a.js-edit-date.card-date:visible').first().click();
  const pop = page.locator('.js-pop-over:visible').last();
  const day = pop.locator('.js-calendar-day:visible').nth(15);
  state.due = await day.getAttribute('data-date');
  await day.click();
  await pop.locator('.js-submit-date').click();
  await card.locator('a.add-checklist:visible,a.add-checklist-top:visible').last().click();
  const form = card.locator('form.js-add-checklist:visible').last();
  await form.locator('textarea').fill('Verify '+run);
  await form.locator('button[type=submit]').click();
  const check = card.locator('.js-checklist').filter({hasText:'Verify '+run}).first();
  await check.waitFor();
  const item = check.locator('form.js-add-checklist-item:visible').last();
  try { await item.waitFor({timeout:2000}); }
  catch { await check.locator('a.add-checklist-item:visible').last().click(); }
  await item.locator('textarea').fill('Check asset');
  await item.locator('button[type=submit]').click();
  const comment = card.locator('form.js-new-comment-form');
  await comment.locator('textarea').first().fill('Reviewed '+run);
  await comment.locator('button.js-add-comment').click();
  await card.locator('.comment-text').filter({hasText:'Reviewed '+run}).first().waitFor({timeout:30000});
  await card.locator('.js-add-attachment:visible').first().click();
  await page.locator('.js-attach-file').setInputFiles({name:'proof-'+run+'.png',mimeType:'image/png',buffer:png});
  state.attachmentSHA256 = await ensureDownload(page, run);
  state.cardDetails = true;
  await page.goto(state.boardURL);
  await minicard(page,'Control '+run).waitFor();
  const viewport = page.viewportSize();
  try {
    await page.setViewportSize({width:1280,height:640});
    await page.locator('.js-open-filter-view:visible').first().click();
    const label = page.locator('.js-toggle-label-filter:visible').filter({hasText:mark});
    const panel = page.locator('.board-sidebar.is-open');
    const bounds = await panel.boundingBox();
    assert.ok(bounds, 'Label filter panel is visible in a short window');
    await page.mouse.move(Math.round(bounds.x + bounds.width - 28), Math.round(bounds.y + bounds.height / 2));
    const hit = () => label.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.left + 24, rect.top + rect.height / 2));
    });
    for (let attempt = 0; attempt < 8 && !await hit(); attempt++) {
      await page.mouse.wheel(0,280);
      await page.waitForTimeout(120);
    }
    assert.ok(await panel.evaluate(element => element.scrollTop > 0), 'The outer native sidebar receives wheel input');
    assert.ok(await hit(), 'The original label checkbox can be reached by scrolling in a short window');
    await label.click();
    await minicard(page,'Control '+run).waitFor({state:'hidden'});
    await minicard(page,'Review '+run).waitFor();
    state.labelFilter = true;
    await label.click();
    await minicard(page,'Review '+run).waitFor({state:'hidden'});
    await minicard(page,'Control '+run).waitFor();
    await label.click();
    await minicard(page,'Review '+run).waitFor();
    await minicard(page,'Control '+run).waitFor();
  } finally {
    await page.setViewportSize(viewport);
  }
}
export async function concurrentComments(a, b, state, run) {
  async function open(page) {
    await page.goto(state.boardURL);
    await minicard(page,'Review '+run).locator('.minicard-title-text').first().click();
    return page.locator('.card-details:visible form.js-new-comment-form').last();
  }
  const comments = ['Commit A ' + run, 'Commit B ' + run];
  const forms = await Promise.all([open(a),open(b)]);
  // WeKan shares drafts by account and card across windows. Fill and submit
  // in one browser task so the other window's draft cannot replace this text.
  await Promise.all(forms.map((form, index) => form.evaluate((element, text) => {
    const input = element.querySelector('textarea');
    input.value = text;
    input.dispatchEvent(new Event('input', {bubbles:true}));
    element.requestSubmit(element.querySelector('button.js-add-comment'));
  }, comments[index])));
  await Promise.all([a,b].flatMap(page => comments.map(text => page.locator('.comment-text')
    .getByText(text, {exact:true}).waitFor({timeout:30000}))));
  state.concurrentComments = true;
}
