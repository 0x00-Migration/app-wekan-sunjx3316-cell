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
  let unwatch;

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
      let message;
      const deadline = Date.now() + 2000;
      for (;;) {
        try { message = JSON.parse(file.text); break; }
        catch (error) {
          if (Date.now() >= deadline || stopped) throw error;
          await wait(25);
          file = await fs.readText(root, path);
        }
      }
      await fs.delete(root, path);
      receiveIndex++;
      // A slow HTTP consumer should not stall unrelated replies or window
      // controls. Each direction acknowledges reading the private file.
      void Promise.resolve(receive(message)).catch(failed);
    }
  }

  function close() {
    stopped = true;
    wake();
    unwatch?.();
    window.removeEventListener('storage', storage);
  }

  window.addEventListener('storage', storage);
  if (fs.watch) {
    void Promise.resolve().then(() => fs.watch(root, folder, wake)).then(remove => {
      if (typeof remove !== 'function') return;
      if (stopped) remove();
      else unwatch = remove;
    }, () => {});
  }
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
      const temporary = path + '.tmp';
      try {
        // A freshly created file is visible to another acdes instance while
        // it is still being written. Publish the complete frame by renaming.
        await fs.writeFile(root, temporary, JSON.stringify(message), { create: 'new' });
        await fs.rename(root, temporary, path);
        signal(index);
        const deadline = Date.now() + timeoutMs;
        while (!stopped && Date.now() < deadline) {
          try { await fs.stat(root, path); }
          catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
          }
          await wait(35);
        }
        throw new Error(sendPrefix + ' ' + message.kind + ' frame ' + index + ' was not acknowledged');
      } catch (error) {
        await fs.delete(root, temporary).catch(() => {});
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
