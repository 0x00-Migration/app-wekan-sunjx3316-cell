import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createPeerMailbox, decodePeerBytes, encodePeerBytes } from '../public/wekan-peer-mailbox.mjs';

globalThis.window = new EventTarget();
const token = 'a'.repeat(64);

test('two companion windows exchange binary chunks in order and acknowledge delivery', async () => {
  const entries = new Map();
  const missing = () => Object.assign(new Error('Not found'), { code: 'ENOENT' });
  const fs = {
    async readText(root, path) {
      if (!entries.has(path)) throw missing();
      return { text: entries.get(path) };
    },
    async writeFile(root, path, text, options) {
      assert.equal(options.create, 'new');
      assert.equal(entries.has(path), false);
      assert.match(path, /\.tmp$/);
      entries.set(path, '');
      await delay(50);
      entries.set(path, text);
    },
    async rename(root, from, to) {
      assert.match(to, /\.json$/);
      assert.equal(entries.has(to), false);
      entries.set(to, entries.get(from));
      entries.delete(from);
    },
    async delete(root, path) { entries.delete(path); },
    async stat(root, path) { if (!entries.has(path)) throw missing(); },
  };
  const ownerMessages = [];
  const companionMessages = [];
  let receivedResponse;
  const finished = new Promise(resolve => { receivedResponse = resolve; });
  const failures = [];
  const failed = error => failures.push(error);
  const owner = createPeerMailbox(fs, {
    token, owner: true, failed, receive: message => ownerMessages.push(message),
  });
  const companion = createPeerMailbox(fs, {
    token, owner: false, failed,
    async receive(message) {
      companionMessages.push(message);
      if (message.kind === 'end') receivedResponse();
      // Application work can be slow without blocking the transport.
      await delay(200);
    },
  });
  try {
    const bytes = Uint8Array.from({ length: 32 * 1024 }, (_, index) => index % 256);
    await Promise.all([
      owner.send({ kind: 'body', bytes: encodePeerBytes(bytes) }),
      owner.send({ kind: 'end' }),
      companion.send({ kind: 'request' }),
    ]);
    await finished;
    assert.equal(entries.size, 0);
    assert.deepEqual(ownerMessages, [{ kind: 'request' }]);
    assert.equal(companionMessages.length, 2);
    assert.deepEqual(decodePeerBytes(companionMessages[0].bytes), bytes);
    assert.equal(companionMessages[1].kind, 'end');
    assert.deepEqual(failures, []);
  } finally {
    owner.close();
    companion.close();
  }
});
