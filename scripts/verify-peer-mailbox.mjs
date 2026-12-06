import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createPeerMailbox, decodePeerBytes, encodePeerBytes } from '../public/wekan-peer-mailbox.mjs';

globalThis.window = new EventTarget();
const token = 'a'.repeat(64);

test('two companion windows exchange binary chunks in order and acknowledge delivery', async () => {
  const entries = new Map();
  const transactions = new Map();
  let next = 0;
  const missing = () => Object.assign(new Error('Not found'), { code: 'ENOENT' });
  const fs = {
    async readText(root, path) {
      if (!entries.has(path)) throw 'no such file or directory';
      return { text: entries.get(path) };
    },
    async openWrite(root, path, options) {
      assert.equal(options.create, 'new');
      assert.equal(entries.has(path), false);
      assert.match(path, /\.json$/);
      const id = String(++next);
      transactions.set(id, { path, text: '' });
      return { id };
    },
    async writeChunk(id, offset, text) {
      assert.equal(offset, 0);
      assert.equal(entries.has(transactions.get(id).path), false);
      await delay(50);
      transactions.get(id).text = new TextDecoder().decode(text);
    },
    async commitWrite(id) {
      const { path, text } = transactions.get(id);
      assert.equal(entries.has(path), false);
      entries.set(path, text);
      await delay(100);
      assert.equal(entries.get(path), text, 'the receiver must not remove a frame during commit');
      transactions.delete(id);
    },
    async writeFile(root, path, text, options) {
      assert.match(path, /\.ack$/);
      assert.equal(options.create, 'new');
      assert.equal(entries.has(path), false);
      entries.set(path, text);
    },
    async abortWrite(id) { transactions.delete(id); },
    async delete(root, path) { entries.delete(path); },
    async stat(root, path) { if (!entries.has(path)) throw Object.assign(missing(), { code: undefined, status: 404 }); },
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
    assert.deepEqual([...entries.keys()].map(path => path.split('/').at(-1)).sort(), ['companion0.ack', 'main1.ack']);
    assert.equal(transactions.size, 0);
    assert.deepEqual(ownerMessages, [{ kind: 'request' }]);
    assert.equal(companionMessages.length, 2);
    assert.deepEqual(decodePeerBytes(companionMessages[0].bytes), bytes);
    assert.equal(companionMessages[1].kind, 'end');
    assert.deepEqual(failures, []);
  } finally {
    owner.close();
    companion.close();
  }
  await delay(70);
  assert.equal(entries.size, 0);
});
