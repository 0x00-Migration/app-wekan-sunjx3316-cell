const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = 'private';
const timeoutMs = 20_000;
const prefix = 'wekan-peers-v1';

export function peerFolder(token) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid WeKan window pairing key');
  return prefix + '/' + token;
}

export function createPeerToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function encodePeerBytes(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

export function decodePeerBytes(value) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export function createPeerMailbox(fs, { token, owner, receive, failed }) {
  const folder = peerFolder(token);
  const sendPrefix = owner ? 'main' : 'companion';
  const receivePrefix = owner ? 'companion' : 'main';
  const storageKey = 'wekan-peer:' + token;
  let sendIndex = 0;
  let receiveIndex = 0;
  let stopped = false;
  let queued = 0;
  let outgoing = Promise.resolve();
  let unblock;

  function wake() {
    unblock?.();
  }

  function storage(event) {
    if (event.key === storageKey) wake();
  }

  function signal(index) {
    // Only an ordinal is shared through web storage. Request bytes never enter it.
    try { localStorage.setItem(storageKey, sendPrefix + index); } catch {}
  }

  async function readIncoming() {
    while (!stopped) {
      const path = folder + '/' + receivePrefix + receiveIndex + '.json';
      let file;
      try { file = await fs.readText(root, path); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        let timer;
        await new Promise(resolve => {
          unblock = resolve;
          timer = setTimeout(resolve, 80);
        });
        clearTimeout(timer);
        unblock = undefined;
        continue;
      }
      const message = JSON.parse(file.text);
      try { await receive(message); }
      finally {
        await fs.delete(root, path);
        receiveIndex++;
      }
    }
  }

  function close() {
    stopped = true;
    wake();
    window.removeEventListener('storage', storage);
  }

  window.addEventListener('storage', storage);
  void readIncoming().catch(error => {
    if (!stopped) { close(); failed(error); }
  });

  function send(message) {
    if (stopped) return Promise.reject(new Error('WeKan companion disconnected'));
    if (queued >= 128) return Promise.reject(new Error('WeKan companion message queue is busy'));
    queued++;
    const delivery = outgoing.then(async () => {
      if (stopped) throw new Error('WeKan companion disconnected');
      const index = sendIndex++;
      const path = folder + '/' + sendPrefix + index + '.json';
      await fs.writeFile(root, path, JSON.stringify(message), { create: 'new' });
      signal(index);
      try {
        const deadline = Date.now() + timeoutMs;
        while (!stopped && Date.now() < deadline) {
          try { await fs.stat(root, path); }
          catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
          }
          await wait(35);
        }
        throw new Error('The WeKan companion did not acknowledge a message');
      } catch (error) {
        await fs.delete(root, path).catch(() => {});
        if (!stopped) { close(); failed(error); }
        throw error;
      }
    }).finally(() => { queued--; });
    outgoing = delivery.catch(() => {});
    return delivery;
  }

  return { send, close };
}
