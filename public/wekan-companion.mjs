import fs from 'acde:fs';
import native from 'acde:window';
import { open } from 'acde:open';
import { createPeerMailbox, createPeerToken, decodePeerBytes, encodePeerBytes, peerFolder } from './wekan-peer-mailbox.mjs';

const root = 'private';
const prefix = '/__wekan/companion/';
const pendingWindow = 'wekan-companion-invitation.json';
const active = new Map();
let companionMailbox;
const processNonce = createPeerToken();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = 32 * 1024;
const zh = navigator.language.startsWith('zh');

async function readRecord(path) {
  const file = await fs.readText(root, path).catch(() => null);
  if (!file) return null;
  try { return JSON.parse(file.text); } catch { return null; }
}

async function clearPending(token) {
  if ((await readRecord(pendingWindow))?.token === token)
    await fs.delete(root, pendingWindow).catch(() => {});
}

function boardPath(value) {
  if (typeof value !== 'string') return null;
  const url = new URL(value, location.origin);
  if (url.origin !== location.origin || !/^\/b\/[^/]+\/[^/]+(?:\/|$)/.test(url.pathname))
    return null;
  return url.pathname + url.search;
}

function localTarget(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || /%2f|%5c|\\/i.test(path.split('?')[0]))
    throw new Error('Invalid WeKan companion path');
  const url = new URL(path, location.origin);
  if (url.origin !== location.origin || /^\/(?:__wekan|_*acde|_desktop|version)(?:\/|$)/i.test(decodeURIComponent(url.pathname)))
    throw new Error('Invalid WeKan companion origin');
  return url;
}

function logConnectionFailure(location, error) {
  const details = String(error?.message || error).replace(/[a-f0-9]{32,}/gi, '[redacted]');
  console.warn('WeKan companion ' + location + ': ' + details);
}

async function copyResponse(mailbox, id, method, response) {
  const headers = [...response.headers].filter(([name]) =>
    !/^(?:set-cookie2?|content-length|content-encoding|transfer-encoding)$/i.test(name));
  await mailbox.send({ kind: 'headers', id, status: response.status, headers });
  async function sendBody(bytes) {
    for (let offset = 0; offset < bytes.length; offset += frame) {
      await mailbox.send({ kind: 'body', id, bytes: encodePeerBytes(bytes.subarray(offset, offset + frame)) });
    }
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await sendBody(value);
      }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  } else if (method !== 'HEAD' && ![204, 205, 304].includes(response.status)) {
    const limit = 64 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > limit) throw new Error('WeKan response is too large');
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.length > limit) throw new Error('WeKan response is too large');
    await sendBody(body);
  }
  await mailbox.send({ kind: 'end', id });
}

function ownerPeer(token, path) {
  const requests = new Map();
  const state = { path, lastSeen: Date.now(), mailbox: null };
  async function forward(job) {
    try {
      const url = localTarget(job.path);
      const headers = new Headers(job.headers);
      if (job.method === 'GET' && headers.get('accept')?.includes('text/html')) {
        headers.set('X-WeKan-Open', '1');
        headers.set('X-WeKan-Companion-Document', '1');
      }
      const body = job.hasBody ? new Blob(job.chunks) : undefined;
      job.chunks = [];
      const response = await fetch(url, {
        method: job.method, headers, credentials: 'same-origin', redirect: 'manual',
        body,
        signal: job.abort.signal,
      });
      if (response.type === 'opaqueredirect') throw new Error('The WeKan response redirected');
      await copyResponse(state.mailbox, job.id, job.method, response);
    } catch {
      if (!job.abort.signal.aborted)
        await state.mailbox.send({ kind: 'fail', id: job.id }).catch(() => {});
    } finally { requests.delete(job.id); }
  }
  function receive(message) {
    state.lastSeen = Date.now();
    if (message.kind === 'connected') {
      state.connected = /^[0-9a-f]{64}$/.test(message.peerNonce ?? '') && message.peerNonce !== processNonce;
      return;
    }
    if (message.kind === 'focus-main') {
      console.info('WeKan companion requested the main window');
      native.requestActivate();
      return;
    }
    if (message.kind === 'closed') { stopPeer(); return; }
    if (message.kind === 'heartbeat') return;
    if (message.kind === 'request') {
      if (requests.size >= 64 || requests.has(message.id)) {
        void state.mailbox.send({ kind: 'fail', id: message.id }).catch(() => {});
        return;
      }
      requests.set(message.id, { ...message, abort: new AbortController(), chunks: [], size: 0 });
      return;
    }
    const job = requests.get(message.id);
    if (!job) return;
    if (message.kind === 'upload') {
      const bytes = decodePeerBytes(message.bytes);
      job.size += bytes.length;
      if (bytes.length <= frame && job.size <= 32 * 1024 * 1024) job.chunks.push(bytes);
      else {
        requests.delete(job.id);
        void state.mailbox.send({ kind: 'fail', id: job.id }).catch(() => {});
      }
    } else if (message.kind === 'ready') {
      if (job.forwarding) return;
      job.forwarding = true;
      void forward(job);
    } else if (message.kind === 'cancel') {
      job.abort.abort();
      requests.delete(job.id);
    }
  }
  const interval = setInterval(() => {
    if (Date.now() - state.lastSeen > 65_000) stopPeer();
  }, 3000);
  function stopPeer() {
    clearInterval(interval);
    active.delete(token);
    for (const job of requests.values()) job.abort.abort();
    requests.clear();
    state.mailbox.close();
    const folder = peerFolder(token);
    setTimeout(() => {
      void Promise.allSettled([clearPending(token), fs.delete(root, folder + '/invite.json'), fs.delete(root, folder + '/claim')])
        .then(async () => {
          const contents = await fs.list(root, folder).catch(() => null);
          if (contents && !contents.entries.length) await fs.delete(root, folder).catch(() => {});
        });
    }, 1250);
  }
  state.mailbox = createPeerMailbox(fs, {
    token, owner: true, receive,
    failed(error) { logConnectionFailure('main private-file transfer', error); stopPeer(); },
  });
  state.stop = stopPeer;
  active.set(token, state);
  return state;
}

export async function openCompanion(path) {
  const selected = boardPath(path);
  if (!selected) throw new Error('A WeKan board is required');
  const visible = [...active.values()].find(peer => peer.path === selected && peer.connected);
  if (visible) {
    await visible.mailbox.send({ kind: 'focus' });
    return;
  }
  if (active.size >= 3) throw new Error(zh ? '请先关闭一个看板窗口。' : 'Close a board window before opening another.');
  const token = createPeerToken();
  const folder = peerFolder(token);
  const invite = { token, path: selected, ownerNonce: processNonce, expires: Date.now() + 60_000 };
  await fs.mkdir(root, folder, { recursive: true });
  await fs.writeFile(root, folder + '/invite.json', JSON.stringify(invite), { create: 'new' });
  const peer = ownerPeer(token, selected);
  try {
    const pending = await readRecord(pendingWindow);
    if (pending?.expires <= Date.now()) await clearPending(pending.token);
    await fs.writeFile(root, pendingWindow, JSON.stringify(invite), { create: 'new' });
    await open('wekan', { kind: 'open-board', companion: token },
      { newWindow: true, size: [1280, 800] });
    const deadline = Date.now() + 35_000;
    while (!peer.connected && Date.now() < deadline && active.has(token)) await wait(120);
    if (!peer.connected) throw new Error('The WeKan board window did not connect');
  } catch (error) { peer.stop(); throw error; }
}

export async function focusMainWindow() {
  const activation = companionMailbox?.send({ kind: 'focus-main' });
  try { await native.minimize(); }
  catch { /* Some host sessions cannot minimize their only app frame. */ }
  await activation;
}

export async function closeCompanions() {
  if (!active.size) return;
  await Promise.all([...active.entries()].map(async ([token, peer]) => {
    try { await peer.mailbox.send({ kind: 'shutdown' }); }
    catch (error) { if (active.has(token)) throw error; }
  }));
  const deadline = Date.now() + 14_000;
  while (active.size && Date.now() < deadline) await wait(100);
  if (active.size) throw new Error(zh ? '请先关闭看板窗口，再退出 WeKan。' : 'Close the board windows before leaving WeKan.');
}

export async function receiveCompanionRequest() {
  let requested;
  const unsubscribe = native.on('request', request => {
    if (request.kind === 'open-board') requested = request;
  });
  try {
    const deadline = Date.now() + 1600;
    while (Date.now() < deadline) {
      if (requested) return requested;
      // acdes may report window zero until the new window has registered.
      // A one-time claim lets that window consume only a live invitation
      // created by a different native WeKan window.
      const pending = await readRecord(pendingWindow);
      if (pending?.expires > Date.now() && pending.ownerNonce !== processNonce &&
          /^[0-9a-f]{64}$/.test(pending.token ?? '')) {
        const claim = peerFolder(pending.token) + '/claim';
        const picked = await fs.writeFile(root, claim, processNonce, { create: 'new' }).then(() => true, () => false);
        if (picked) return { kind: 'open-board', companion: pending.token };
      }
      await wait(120);
    }
    return requested || null;
  } finally { unsubscribe(); }
}

export async function showCompanion(request, bootstrapKey, installDocument) {
  const token = request.companion;
  const folder = peerFolder(token);
  const invite = await readRecord(folder + '/invite.json');
  if (!invite || invite.token !== token) throw new Error('The private WeKan window invitation was not found');
  if (invite.expires < Date.now()) throw new Error('The WeKan window invitation expired');
  if (!boardPath(invite.path) || invite.ownerNonce === processNonce)
    throw new Error('The WeKan invitation does not identify another window and board');
  const claim = folder + '/claim';
  const picker = await fs.readText(root, claim).catch(() => null);
  if (picker && picker.text !== processNonce) throw new Error('Another WeKan window claimed this invitation');
  if (!picker) await fs.writeFile(root, claim, processNonce, { create: 'new' });
  console.info('WeKan companion invitation accepted by native window ' + native.id);
  await fs.delete(root, folder + '/invite.json');
  await clearPending(token);
  const registration = await fetch(prefix + 'setup', {
    method: 'POST', cache: 'no-store',
    headers: { 'X-WeKan-Checkpoint': bootstrapKey, 'X-WeKan-Companion': token },
  });
  if (!registration.ok) throw new Error('Could not connect the WeKan board window (' + registration.status + ')');
  const sharedBackend = registration.headers.get('X-WeKan-Shared-Backend') === '1';

  let mailbox, closed = false, leaving = false;
  const activeCalls = new Map();
  const droppedCalls = new Set();
  let buffered = 0;
  async function command(action, id, data) {
    const response = await fetch(prefix + action + (id ? '?id=' + encodeURIComponent(id) : ''), {
      method: 'POST', cache: 'no-store', body: data,
      headers: { 'X-WeKan-Companion': token },
    });
    if (!response.ok && response.status !== 410)
      throw new Error('Control ' + action + ' returned HTTP ' + response.status);
    return response;
  }
  async function publish(job) {
    await mailbox.send(job);
    if (job.hasBody) {
      for (;;) {
        const response = await command('upload', job.id);
        if (response.status === 410) return;
        if (response.status === 204) break;
        await mailbox.send({ kind: 'upload', id: job.id, bytes: encodePeerBytes(new Uint8Array(await response.arrayBuffer())) });
      }
    }
    await mailbox.send({ kind: 'ready', id: job.id });
  }
  function notice() {
    const title = document.createElement('p');
    title.textContent = zh ? '看板连接已断开。请从 WeKan 主窗口重新打开。' : 'The board disconnected. Reopen it from the main WeKan window.';
    title.style.cssText = 'padding:1rem;font:16px system-ui';
    document.body.replaceChildren(title);
  }
  function stop() {
    closed = true;
    clearInterval(heartbeat);
    mailbox.close();
  }
  async function leave() {
    if (leaving) return;
    leaving = true;
    const connection = globalThis.Meteor?.connection;
    const deadline = Date.now() + 9000;
    while (connection?._anyMethodsAreOutstanding?.() && Date.now() < deadline) await wait(100);
    if (connection?._anyMethodsAreOutstanding?.()) {
      leaving = false;
      window.alert(zh ? '看板仍在等待服务确认。请稍后再关闭窗口。' : 'The board is still awaiting confirmation. Close the window again shortly.');
      return;
    }
    try {
      await mailbox.send({ kind: 'closed' }).catch(() => {});
    } finally {
      stop();
      await native.close();
    }
  }
  function receive(message) {
    if (message.kind === 'shutdown') { void leave(); return; }
    if (message.kind === 'focus') {
      native.show?.();
      native.requestState('filled');
      native.requestActivate();
      return;
    }
    const id = message.id;
    if (!id) return;
    if (droppedCalls.has(id)) {
      if (message.kind === 'end' || message.kind === 'fail') droppedCalls.delete(id);
      return;
    }
    const size = message.kind === 'body' ? message.bytes.length : 0;
    if (buffered + size > 8 * 1024 * 1024) {
      droppedCalls.add(id);
      void command('fail', id).catch(() => {});
      return;
    }
    buffered += size;
    const steps = {
      headers: () => command('headers', id, JSON.stringify({ status: message.status, headers: message.headers })),
      body: () => command('body', id, decodePeerBytes(message.bytes)),
      end: () => command('end', id),
      fail: () => command('fail', id),
    };
    if (!steps[message.kind]) return;
    const task = (activeCalls.get(id) || Promise.resolve()).then(steps[message.kind]);
    activeCalls.set(id, task);
    return task.catch(() => command('fail', id).catch(() => {})).finally(() => {
      buffered -= size;
      if (activeCalls.get(id) === task) activeCalls.delete(id);
    });
  }
  const heartbeat = setInterval(() => {
    void mailbox.send({ kind: 'heartbeat' }).catch(() => {});
  }, 4000);
  mailbox = createPeerMailbox(fs, {
    token, owner: false, receive,
    failed(error) { logConnectionFailure('private-file transfer', error); stop(); notice(); },
  });
  companionMailbox = mailbox;
  native.on('beforeclose', () => {
    if (closed) return true;
    void leave();
    return false;
  });
  async function relayRequests() {
    let consecutiveErrors = 0;
    while (!closed) {
      try {
        const response = await command('next');
        consecutiveErrors = 0;
        if (response.status === 410) {
          if (!closed) { stop(); notice(); }
          return;
        }
        if (response.status === 204) continue;
        const job = await response.json();
        if (job.kind === 'cancel') void mailbox.send(job).catch(() => {});
        else void publish(job).catch(() => { void command('fail', job.id).catch(() => {}); });
      } catch (error) {
        if (closed) return;
        logConnectionFailure('request poll', error);
        if (++consecutiveErrors >= 8) { stop(); notice(); return; }
        await wait(250 * consecutiveErrors);
      }
    }
  }
  if (!sharedBackend) void relayRequests();
  try {
    await mailbox.send({ kind: 'connected', peerNonce: processNonce });
    history.replaceState(null, '', invite.path);
    const headers = { Accept: 'text/html' };
    if (sharedBackend) {
      headers['X-WeKan-Open'] = '1';
      headers['X-WeKan-Companion-Document'] = '1';
    }
    const response = await fetch(invite.path, {
      cache: 'no-store', redirect: 'error', headers,
    });
    if (!response.ok || response.headers.get('X-WeKan-Document') !== '1')
      throw new Error('WeKan board document unavailable');
    await installDocument(await response.text());
    native.setTitle(zh ? 'WeKan - 看板窗口' : 'WeKan - Board Window');
    if (native.bounds?.width < 1050) native.requestState('filled');
    native.requestActivate();
  } catch (error) {
    logConnectionFailure('document load', error);
    await mailbox.send({ kind: 'closed' }).catch(() => {});
    stop();
    notice();
    throw error;
  }
}
