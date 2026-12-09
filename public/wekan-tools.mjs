// Only interact with the same rendered forms and controls as the signed-in user.
const visible = node => node && node.getClientRects().length > 0;
const text = node => node?.textContent?.replace(/\s+/g,' ').trim() || '';
const all = (scope, selector) => [...scope.querySelectorAll(selector)].filter(visible);
const chinese = () => (document.documentElement.lang || navigator.language).startsWith('zh');
const local = (en,zh) => chinese() ? zh : en;

const compactList = '.mini-list.js-select-list';
const listPicker = '.card-details-list-picker';
const addListLinks = '.js-open-empty-add-list,.js-add-list-here';
const cardIconControls = [
  'a.add-label.js-add-labels', 'a.js-due-date', 'a.js-add-attachment',
  'a.add-checklist-top', 'a.add-checklist', 'a.add-checklist-item'
].map(selector => '.card-details ' + selector).join(',');
const controls = [
  '.js-add-board > a', '.js-open-header-member-menu', '.js-pop-over[data-popup="memberMenuPopup"] a.js-logout',
  addListLinks, '.js-card-composer', compactList,
  '.js-add-attachment', '.js-open-filter-view', '.js-add-labels', '.js-due-date', '.js-close-card-details',
  cardIconControls
].join(',');
function nameControl(node) {
  if (!node.matches('a:not([href]),a[href="#"]')) return;
  node.setAttribute('role','button');
  node.tabIndex = 0;
  if (node.matches(cardIconControls)) {
    for (const child of node.children) {
      if (child.matches('i.fa')) child.style.pointerEvents = 'none';
    }
  }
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
  const summary = listPicker + ' summary';
  const summaries = root.matches(summary) ? [root] : root.querySelectorAll(summary);
  for (const element of summaries) element.setAttribute('aria-label',local('Move card to another list','将卡片移到其他列表'));
  const downloads = root.matches('a.js-download') ? [root] : root.querySelectorAll('a.js-download');
  for (const link of downloads) {
    const filename = text(link.closest('.attachment-item')?.querySelector('.attachment-details b'));
    if (filename) link.setAttribute('aria-label',(link.title || local('Download','下载'))+' '+filename);
  }
}
const addListButton = document.createElement('button');
addListButton.type = 'button';
addListButton.className = 'board-header-btn wekan-add-list';
const listEditor = board => all(board,'.js-add-list-inline textarea:not(:disabled)').at(-1);
const listTrigger = board => all(board,addListLinks).at(-1);
let waitingForListEditor;

addListButton.onclick = () => {
  const board = document.querySelector('.board-canvas');
  if (!visible(board)) return;
  const editor = listEditor(board);
  if (editor) {
    editor.focus();
    return;
  }
  const trigger = listTrigger(board);
  if (trigger) {
    waitingForListEditor = board;
    trigger.click();
  }
};

function placeAddListButton() {
  const toolbar = document.querySelector('.board-header-controls');
  const board = document.querySelector('.board-canvas');
  const editor = visible(board) && listEditor(board);
  if (waitingForListEditor && (waitingForListEditor !== board || editor)) {
    if (waitingForListEditor === board) editor.focus();
    waitingForListEditor = null;
  }
  if (!toolbar || !visible(board) || (!editor && !listTrigger(board))) {
    addListButton.remove();
  } else if (addListButton.parentNode !== toolbar) {
    addListButton.textContent = local('Add list','添加列表');
    toolbar.appendChild(addListButton);
  }
}

let placeBoardWindowButton;
nameElements(document.documentElement);
new MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes) nameElements(node);
  placeBoardWindowButton?.();
  placeAddListButton();
}).observe(document.documentElement,{childList:true,subtree:true});
function activateControl(event, selector, stopShortcut = false) {
  if (event.defaultPrevented || event.repeat || !['Enter',' '].includes(event.key)) return;
  const target=event.target;
  if (target instanceof Element && target.matches(selector) && target.matches('a:not([href]),a[href="#"]')) {
    event.preventDefault();
    if (stopShortcut) event.stopPropagation();
    target.click();
  }
}
// A focused card action owns Space, which WeKan also uses to assign cards.
document.addEventListener('keydown', event => activateControl(event, cardIconControls, true), true);
document.addEventListener('keydown', event => activateControl(event, controls));

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || !['Enter', ' '].includes(event.key)) return;
  const option = event.target instanceof Element && event.target.closest(listPicker + ' [role="option"]');
  if (!option) return;
  const originalSummary = option.closest(listPicker).querySelector('summary');
  const destinationId = option.dataset.listId;
  const destination = text(option);
  if (!destination || destination === text(originalSummary)) return;
  const route = location.pathname;
  const segments = route.split('/');
  const boardRoute = segments.slice(0, 4).join('/');
  const cardId = globalThis.Package?.blaze?.Blaze?.getData(option.closest('.card-details'))?._id || segments[4];
  let deadline = performance.now() + 10000;
  let restored = false;
  function restoreFocus() {
    if (location.pathname !== route && location.pathname !== boardRoute) return;
    const picker = all(document, listPicker).at(-1);
    const summary = picker?.querySelector('summary');
    const focused = document.activeElement;
    const selected = picker?.querySelector('[role="option"][aria-selected="true"]');
    const movedCard = cardId && destinationId && document.getElementById('js-list-' + destinationId)
      ?.querySelector('.js-minicard[data-card-id="' + CSS.escape(cardId) + '"]');
    if (![document.body, document.documentElement, option, originalSummary, summary, selected, movedCard].includes(focused)) return;
    const reachedDestination = destinationId ? selected?.dataset.listId === destinationId : text(summary) === destination;
    const focusTarget = visible(summary) && reachedDestination ? summary : !picker && visible(movedCard) ? movedCard : null;
    if (focusTarget) {
      // Blaze can replace the picker before WeKan focuses the original summary.
      // If WeKan closes the details, focus the same card in its new list.
      if (focusTarget === summary) picker.open = false;
      if (focused !== focusTarget) focusTarget.focus();
      if (!restored) {
        restored = true;
        deadline = performance.now() + 1000;
      }
    }
    if (performance.now() < deadline) setTimeout(restoreFocus, 100);
  }
  setTimeout(restoreFocus, 100);
}, true);

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const needsPNGType = file => /\.png$/i.test(file.name) && file.type !== 'image/png';
const replayedSelections = new WeakSet();

async function deliverAttachmentSelection(input, selection, files) {
  const typed = await Promise.all(files.map(async file => {
    if (!needsPNGType(file)) return file;
    const header = new Uint8Array(await file.slice(0, pngSignature.length).arrayBuffer());
    if (!pngSignature.every((byte, index) => header[index] === byte)) return file;
    return new File([file], file.name, {type:'image/png', lastModified:file.lastModified});
  })).catch(() => files);
  if (!input.isConnected || input.files !== selection) return;
  if (typed.some((file, index) => file !== files[index])) {
    try {
      const transfer = new DataTransfer();
      for (const file of typed) transfer.items.add(file);
      input.files = transfer.files;
    } catch {
      // A host without a writable FileList can still use WeKan's default upload.
    }
  }
  const change = new Event('change', {bubbles:true});
  replayedSelections.add(change);
  input.dispatchEvent(change);
}

document.addEventListener('change', event => {
  const input = event.target;
  if (replayedSelections.has(event) || !(input instanceof HTMLInputElement) ||
      !input.matches('input.js-attach-file[type=file]')) return;
  const selection = input.files;
  const files = Array.from(selection);
  if (!files.some(needsPNGType)) return;
  // Native choosers may hand over a PNG as generic binary. Give the original
  // attachment handler the verified PNG type before it creates upload metadata.
  event.stopImmediatePropagation();
  void deliverAttachmentSelection(input, selection, files);
}, true);

const openBoardRequest = 'open-board';
const isBoardURL = url => url.origin === 'http://acde.local' && /^\/b\/[^/]+\/[^/]+(?:\/|$)/.test(url.pathname);

function followBoardRequest(request) {
  if (request.kind !== openBoardRequest || typeof request.path !== 'string' || !request.path.startsWith('/b/')) return;
  const target = new URL(request.path, location.origin);
  const path = target.pathname + target.search;
  if (!isBoardURL(target) || path !== request.path || path === location.pathname + location.search) return;
  const router = globalThis.Package?.['ostrio:flow-router-extra']?.FlowRouter;
  if (router) router.go(path);
  else location.assign(path);
}

function addBoardWindowButton(open, parent) {
  const companionPage = Boolean(document.querySelector('meta[name="wekan-companion-page"]'));
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'board-header-btn wekan-open-board-window';
  button.title = companionPage ? local('Bring the main window to front', '切换到主窗口')
    : local('Open board in a new window', '在新窗口打开看板');
  button.setAttribute('aria-label', button.title);
  const icon = document.createElement('i');
  icon.className = 'fa fa-external-link';
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'board-header-btn-label';
  label.textContent = companionPage ? local('Main window', '主窗口') : local('New window', '新窗口');
  button.append(icon, label);
  button.onclick = async () => {
    const url = new URL(location.href);
    if (!isBoardURL(url)) return;
    const path = url.pathname + url.search;
    button.disabled = true;
    try {
      if (companionPage) {
        const { focusMainWindow } = await import('/wekan-companion.mjs');
        await focusMainWindow();
      } else if (document.querySelector('meta[name="wekan-native-peer"]')) {
        const { openCompanion } = await import('/wekan-companion.mjs');
        await openCompanion(path);
      } else {
        // Some desktop hosts use the entry URL, then deliver the requested board.
        await open('wekan', { kind: openBoardRequest, path }, { parent, newWindow: true, size: [1280,800], path });
      }
    } catch (error) {
      console.error('WeKan could not open the board window:', error);
      window.alert(local('Could not open the board in a new window.', '无法在新窗口打开看板。'));
    } finally {
      button.disabled = false;
    }
  };
  placeBoardWindowButton = () => {
    const toolbar = document.querySelector('.board-header-controls');
    if (toolbar && button.parentNode !== toolbar) toolbar.appendChild(button);
  };
  placeBoardWindowButton();
}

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

const opener = await import('acde:open').catch(() => null);
if (opener) {
  const { window: host } = await import('acde:window');
  host.on('request', followBoardRequest);
  addBoardWindowButton(opener.open, host.id);

  const nativeCardStyle = document.createElement('style');
  nativeCardStyle.textContent = `
    @media (min-width: 801px) {
      /* Give the checklist opener a hit area independent of its icon. */
      .card-details .checklists-title a.add-checklist-top.js-open-inlined-form {
        display: inline-block;
        min-height: 24px;
        line-height: 24px;
      }

      /* Use the same desktop layer as the card's date picker. */
      body:has(.card-details .js-add-labels.is-active) .js-pop-over[data-popup="cardLabelsPopup"],
      body:has(.card-details .js-add-labels.is-active) .js-pop-over[data-popup="createLabelPopup"],
      body:has(.card-details .js-add-attachment.is-active) .js-pop-over[data-popup="cardAttachmentsPopup"] {
        position: fixed;
        top: 12px !important;
        left: max(12px, calc(50% - 190px)) !important;
        box-sizing: border-box;
        max-height: calc(100vh - 24px);
        margin-top: 0;
        overflow: auto;
      }
    }`;
  document.head.appendChild(nativeCardStyle);
}
placeAddListButton();
