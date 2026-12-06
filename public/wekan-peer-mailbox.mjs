const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = 'private';
const timeoutMs = 20_000;
const prefix = 'wekan-peers-v1';
const missing = error => ['ENOENT', 'not_found'].includes(error?.code) || error?.status === 404 ||
  /no such file or directory|\bENOENT\b|file not found/i.test(String(error?.message ?? error));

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

  const framePath = (direction, index) => folder + '/' + direction + index + '.json';
  const acknowledgment = (direction, index) => folder + '/' + direction + index + '.ack';
  async function remove(path) {
    await fs.delete(root, path).catch(error => { if (!missing(error)) throw error; });
  }

  async function readIncoming() {
    while (!stopped) {
      const path = framePath(receivePrefix, receiveIndex);
      let file;
      try { file = await fs.readText(root, path); }
      catch (error) {
        if (!missing(error)) throw new Error('Read frame ' + receiveIndex + ': ' + String(error?.message ?? error));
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
          file = await fs.readText(root, path).catch(readError => {
            if (missing(readError)) return { text: '' };
            throw readError;
          });
        }
      }
      // The writer owns the message file until its cross-process commit has
      // returned. Deleting it here can race the native writer's final stat.
      const index = receiveIndex;
      await fs.writeFile(root, acknowledgment(receivePrefix, index), '1', { create: 'new' });
      if (index) await remove(acknowledgment(receivePrefix, index - 1));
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
    const last = receiveIndex - 1;
    if (last >= 0) {
      const removeFinalAck = async () => {
        for (let attempt = 0; attempt < 20; attempt++) {
          try { await fs.stat(root, framePath(receivePrefix, last)); }
          catch (error) {
            if (missing(error)) await remove(acknowledgment(receivePrefix, last)).catch(() => {});
            return;
          }
          await wait(50);
        }
      };
      void removeFinalAck();
    }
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
      const path = framePath(sendPrefix, index);
      let stream;
      let operation = 'open';
      try {
        // Use the native atomic writer used for WeKan's checkpoints. It keeps
        // an incomplete frame out of the other acdes instance's directory.
        ({ id: stream } = await fs.openWrite(root, path, { create: 'new' }));
        operation = 'write';
        await fs.writeChunk(stream, 0, new TextEncoder().encode(JSON.stringify(message)));
        operation = 'commit';
        await fs.commitWrite(stream);
        stream = undefined;
        signal(index);
        operation = 'await';
        const deadline = Date.now() + timeoutMs;
        while (!stopped && Date.now() < deadline) {
          try {
            const ack = await fs.readText(root, acknowledgment(sendPrefix, index));
            if (ack.text === '1') {
              await remove(path);
              return;
            }
          }
          catch (error) {
            if (!missing(error)) throw error;
          }
          await wait(35);
        }
        throw new Error(sendPrefix + ' ' + message.kind + ' frame ' + index + ' was not acknowledged');
      } catch (error) {
        if (stream) await fs.abortWrite(stream).catch(() => {});
        await fs.delete(root, path).catch(() => {});
        const failure = new Error(operation + ' ' + sendPrefix + ' frame ' + index + ': ' + String(error?.message ?? error));
        if (!stopped) { close(); failed(failure); }
        throw failure;
      }
    }).finally(() => { queued--; });
    outgoing = delivery.catch(() => {});
    return delivery;
  }

  return { send, close };
}
