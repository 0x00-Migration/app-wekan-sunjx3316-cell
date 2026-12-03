// Only interact with the same rendered forms and controls as the signed-in user.
const visible = node => node && node.getClientRects().length > 0;
const text = node => node?.textContent?.replace(/\s+/g,' ').trim() || '';
const all = (scope, selector) => [...scope.querySelectorAll(selector)].filter(visible);
const chinese = () => (document.documentElement.lang || navigator.language).startsWith('zh');
const local = (en,zh) => chinese() ? zh : en;

const compactList = '.mini-list.js-select-list';
const controls = [
  '.js-add-board > a', '.js-open-empty-add-list', '.js-add-list-here', '.js-card-composer', compactList,
  '.js-add-attachment', '.js-open-filter-view', '.js-add-labels', '.js-due-date', '.js-close-card-details'
].join(',');
function nameControl(node) {
  if (!node.matches('a:not([href]),a[href="#"]')) return;
  node.setAttribute('role','button');
  node.tabIndex = 0;
  if (node.matches(compactList)) {
    const heading = node.querySelector('.list-header-name');
    if (heading && node.id) {
      heading.id ||= node.id + '-label';
      node.setAttribute('aria-labelledby',heading.id);
    }
  } else if (!node.getAttribute('aria-label') && (node.title || text(node))) {
    node.setAttribute('aria-label',node.title || text(node));
  }
}
function nameElements(root) {
  if (!(root instanceof Element)) return;
  if (root.matches(controls)) nameControl(root);
  for (const link of root.querySelectorAll(controls)) nameControl(link);
  const summary = '.card-details-list-picker summary';
  const summaries = root.matches(summary) ? [root] : root.querySelectorAll(summary);
  for (const element of summaries) element.setAttribute('aria-label',local('Move card to another list','将卡片移到其他列表'));
  const downloads = root.matches('a.js-download') ? [root] : root.querySelectorAll('a.js-download');
  for (const link of downloads) {
    const filename = text(link.closest('.attachment-item')?.querySelector('.attachment-details b'));
    if (filename) link.setAttribute('aria-label',(link.title || local('Download','下载'))+' '+filename);
  }
}
nameElements(document.documentElement);
new MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes) nameElements(node);
}).observe(document.documentElement,{childList:true,subtree:true});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || !['Enter',' '].includes(event.key)) return;
  const target=event.target;
  if (target instanceof Element && target.matches(controls) && target.matches('a:not([href]),a[href="#"]')) {
    event.preventDefault();
    target.click();
  }
});

function reject(code,message) { const error = new Error(message); error.code = code; throw error; }
function one(items,kind) {
  if (items.length !== 1) reject(items.length ? 'ambiguous' : 'not_found',kind+' must identify one visible item.');
  return items[0];
}
function list(name) {
  return one(all(document,'.js-list').filter(node=>text(node.querySelector('.list-header-name'))===name),'List '+name);
}
function titles(column,title) {
  return all(column,'.js-minicard .minicard-title-text').filter(node=>text(node)===title);
}
function expectBoard() {
  if (!visible(document.querySelector('.board-canvas'))) reject('open_board','Sign in and open the target board.');
}
async function waitFor(find, signal, message) {
  const expires = Date.now()+15000;
  for (;;) {
    if (signal?.aborted) reject('cancelled','The operation was cancelled.');
    const found = find();
    if (found) return found;
    if (Date.now()>=expires) reject('timeout',message);
    await new Promise(ok=>setTimeout(ok,100));
  }
}
function requireText(args,key) {
  const value=args?.[key];
  if (typeof value!=='string' || !value.trim() || value.length>512) reject('invalid_argument','Invalid '+key);
  return value.trim();
}
function click(node) {
  if (!node || !visible(node) || node.matches(':disabled,.is-disabled,[aria-disabled="true"]')) reject('unavailable','The requested control is unavailable to this user.');
  node.click();
}
const actions = {
  async create_card(args,signal) {
    const columnName=requireText(args,'list'), title=requireText(args,'title');
    const column=list(columnName);
    if (titles(column,title).length) reject('already_exists','A visible card already has that title in this list.');
    click(all(column,'.js-card-composer').at(-1));
    const field=await waitFor(()=>all(column,'.js-card-title')[0],signal,'Card editor did not open.');
    field.focus();
    field.value=title;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    click(field.closest('form').querySelector('button[type=submit]'));
    await waitFor(()=>titles(list(columnName),title).length===1,signal,'Card creation was not observed.');
    return {list:columnName,title};
  },
  async move_card(args,signal) {
    const from=requireText(args,'from_list'),to=requireText(args,'to_list'),title=requireText(args,'title');
    if(from===to) reject('invalid_argument','Choose two different lists.');
    const card=one(titles(list(from),title),'Card '+title);
    if(titles(list(to),title).length) reject('ambiguous','The destination already contains a card with that title.');
    click(card);
    const panel=await waitFor(()=>all(document,'.card-details').at(-1),signal,'Card details did not open.');
    const picker=panel.querySelector('.card-details-list-picker');
    if(!picker)reject('unavailable','Moving the card is unavailable to this user or in this board.');
    if(!picker.open)click(picker.querySelector('summary'));
    const destination=one(all(picker,'[role=option]').filter(node=>text(node)===to),'Destination '+to);
    click(destination);
    await waitFor(()=>titles(list(to),title).length===1 && !titles(list(from),title).length,signal,'The move was not observed.');
    const close=all(panel,'.js-close-card-details').at(-1);
    if(close)click(close);
    return {title,from_list:from,to_list:to};
  },
  async filter_by_label(args,signal) {
    const label=requireText(args,'label');
    if(typeof args.enabled!=='boolean') reject('invalid_argument','enabled must be a boolean.');
    if(!all(document,'.js-toggle-label-filter').length) click(all(document,'.js-open-filter-view')[0]);
    await waitFor(()=>all(document,'.js-toggle-label-filter').length,signal,'Label filters did not open.');
    const row=one(all(document,'.js-toggle-label-filter').filter(node=>text(node.querySelector('.sidebar-list-item-description'))===label),'Label '+label);
    const box=row.querySelector('input[type=checkbox]');
    const item=row.closest('li');
    // The original checkbox cycles through include, exclude and clear.
    // Read the rendered filter row because the browser changes checked before WeKan updates it.
    const current=()=>item.classList.contains('excluded') ? 'exclude' : item.classList.contains('active') ? 'include' : 'clear';
    const nextState={clear:'include',include:'exclude',exclude:'clear'};
    const desired=args.enabled ? 'include' : 'clear';
    let state=current();
    while(state!==desired) {
      const next=nextState[state];
      click(box);
      await waitFor(()=>current()===next,signal,'The requested filter state was not observed.');
      state=next;
    }
    return {label,enabled:args.enabled};
  },
  async set_card_label(args,signal) {
    const column=requireText(args,'list'), title=requireText(args,'title'), label=requireText(args,'label');
    if(typeof args.enabled!=='boolean') reject('invalid_argument','enabled must be a boolean.');
    const card=one(titles(list(column),title),'Card '+title);
    const panels=()=>all(document,'.card-details').filter(node=>node.getAttribute('aria-label')?.endsWith(': '+title));
    const existing=panels();
    let panel, popup, opened=false;
    try {
      if(card.closest('.js-minicard').matches('.is-selected') && existing.length===1) {
        [panel]=existing;
      } else {
        click(card);
        panel=await waitFor(()=>panels().find(node=>!existing.includes(node)),signal,'Card details did not open.');
        opened=true;
      }
      const folded=panel.querySelector('[data-section="labels"] button[aria-expanded="false"]');
      if(folded) {
        click(folded);
        await waitFor(()=>panel.querySelector('[data-section="labels"] button[aria-expanded="true"]'),signal,'The labels section did not open.');
      }
      const add=all(panel,'.js-add-labels').at(-1);
      const labelPopup='.js-pop-over[data-popup="cardLabelsPopup"]';
      const previous=all(document,labelPopup).at(-1);
      if(previous) click(previous.querySelector('.js-close-pop-over'));
      click(add);
      popup=await waitFor(()=>all(document,labelPopup).at(-1),signal,'The label picker did not open.');
      const choices=()=>all(popup,'.js-select-label').filter(node=>text(node)===label);
      const option=one(choices(),'Label '+label);
      if(option.classList.contains('active')!==args.enabled) click(option);
      await waitFor(()=>choices()[0]?.classList.contains('active')===args.enabled,signal,'The requested label state was not observed.');
      return {list:column,title,label,enabled:args.enabled};
    } finally {
      const closePopup=popup?.querySelector('.js-close-pop-over');
      if(visible(closePopup)) click(closePopup);
      const closeCard=opened && panel.querySelector('.js-close-card-details');
      if(visible(closeCard)) click(closeCard);
    }
  }
};
let running=false;
export async function invoke(name,args,signal) {
  if(running)return {error:{code:'busy',message:'Another board operation is in progress.'}};
  if(!Object.hasOwn(actions,name))return {error:{code:'unknown_action',message:'Unknown board action.'}};
  running=true;
  try {
    if(signal?.aborted)reject('cancelled','The operation was cancelled.');
    expectBoard();
    return {ok:true,output:await actions[name](args,signal)};
  } catch(error) {
    return {error:{code:error.code || 'failed',message:error.message}};
  } finally {running=false;}
}
try {
  const { actions: registry } = await import('acde:actions');
  for(const name of Object.keys(actions)) registry.handle(name,(args,call)=>invoke(name,args,call.signal));
  document.documentElement.dataset.wekanActions = 'registered';
} catch {
  // Standard browser previews have no Dopame action registry.
}
