import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { registerHooks } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import { chunkSize, packet, receiver } from '../workers/protocol.mjs';

// Exercise the actual HTTP backend with native Request/Response streams. The
// small worker double records real protocol frames and lets the test decide
// exactly when the worker or the requester goes away.
const workers = [];
globalThis.__wekanLifecycleHost = {
  info: { os: 'linux', packageRoot: '/test-package', dataDir: '/test-data' },
  spawnWorker(_exe, _args, events) {
    const frames = [];
    const decode = receiver((control, bytes) => frames.push({ ...control, bytes }));
    const exit = Promise.withResolvers();
    const worker = {
      frames, exited: exit.promise,
      async write(bytes) {
        decode(bytes);
        await worker.writeGate;
      },
      closeStdin: async () => exit.resolve({ code: 0 }),
      terminate: () => exit.resolve({ code: 1 }),
      reply: control => events.stdout(packet(control)),
    };
    workers.push(worker);
    return worker;
  },
};
registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'acde:backend') return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,export const {info,spawnWorker}=globalThis.__wekanLifecycleHost' };
} });
const backend = (await import('../server.mjs')).default;
const origin = 'http://acde.local';
const status = () => backend.fetch(new Request(origin + '/__wekan/status'));
const retry = () => backend.fetch(new Request(origin + '/__wekan/retry', {
  method: 'POST', headers: { 'X-WeKan-Retry': '1' },
}));
const results = [];
function check(name, passed) { results.push({ name, passed }); }
const deadline = setTimeout(() => { throw new Error('Timed out waiting for a request to settle'); }, 12_000);
await status();
let worker = workers[0];
worker.reply({ type: 'ready' });

for (const mode of ['complete', 'cancel', 'error']) {
  const req = new Request(origin + '/attachments/example.png');
  const before = getEventListeners(req.signal, 'abort').length;
  const reply = backend.fetch(req);
  await tick();
  const { id } = worker.frames.findLast(frame => frame.type === 'request');
  worker.reply({ type: 'headers', id, status: 200, headers: [] });
  const response = await reply;
  if (mode === 'cancel') await response.body.cancel();
  else if (mode === 'complete') { worker.reply({ type: 'end', id }); await response.arrayBuffer(); }
  else {
    worker.reply({ type: 'error', id, message: 'synthetic read error' });
    await assert.rejects(response.arrayBuffer(), /synthetic read error/);
  }
  check(mode + ' download removes its abort listener', getEventListeners(req.signal, 'abort').length === before);
}

function upload() {
  let source, cancelled = false;
  const controller = new AbortController();
  const body = new ReadableStream({
    start(c) { source = c; },
    cancel() { cancelled = true; },
  });
  const req = new Request(origin + '/attachments/upload', { method: 'POST', body, duplex: 'half', signal: controller.signal });
  return { req, source, controller, cancelled: () => cancelled };
}
{
  const input = upload();
  const data = Uint8Array.from({length: chunkSize + 17}, (_, i) => i % 251);
  input.source.enqueue(data);
  input.source.close();
  const reply = backend.fetch(input.req);
  await tick();
  const { id } = worker.frames.findLast(frame => frame.type === 'request');
  const outgoing = worker.frames.filter(frame => frame.id === id);
  assert.deepEqual(outgoing.map(frame => frame.type), ['request', 'body', 'body', 'end']);
  assert.deepEqual(Buffer.concat(outgoing.filter(frame => frame.type === 'body').map(frame => frame.bytes)), Buffer.from(data));
  check('completed upload releases its reader', !input.req.body.locked);
  worker.reply({ type: 'headers', id, status: 201, headers: [] });
  worker.reply({ type: 'end', id });
  assert.equal((await reply).status, 201);
}
{
  const input = upload();
  input.controller.abort();
  const count = worker.frames.length;
  const reply = backend.fetch(input.req);
  await tick();
  check('already-cancelled upload never enters the worker', worker.frames.length === count);
  check('already-cancelled upload releases its source', input.cancelled() && !input.req.body.locked);
  // A backend which ignores the original abort must still finish this fixture.
  if (worker.frames.length > count) {
    const { id } = worker.frames.findLast(frame => frame.type === 'request');
    worker.reply({ type: 'error', id, message: 'unexpected request' });
    input.source.close();
  }
  assert.equal((await reply).status, 502);
}
for (const mode of ['abort', 'failure', 'shutdown']) {
  const input = upload();
  const reply = backend.fetch(input.req);
  await tick();
  const id = worker.frames.findLast(frame => frame.type === 'request').id;
  if (mode === 'abort') input.controller.abort();
  let stalled, blocked;
  if (mode === 'failure') {
    stalled = Promise.withResolvers();
    worker.writeGate = stalled.promise;
    blocked = backend.fetch(new Request(origin + '/attachments/busy.png'));
    await tick();
    worker.reply({ type: 'failure', message: 'synthetic worker failure' });
  }
  if (mode === 'shutdown') await backend.shutdown();
  // A broken implementation left this reader awaiting new bytes. A synthetic
  // final chunk makes any resulting writes visible without hanging the test.
  await tick();
  check(mode + ' cancels the waiting upload source', input.cancelled());
  check(mode + ' releases the upload reader', !input.req.body.locked);
  let receiver = worker;
  if (mode === 'failure') {
    await retry();
    receiver = workers.at(-1);
    receiver.reply({ type: 'ready' });
    const fresh = backend.fetch(new Request(origin + '/attachments/fresh.png'));
    await tick();
    const path = frame => frame.path === '/attachments/fresh.png';
    check('replacement serves new requests while retired worker write remains pending', receiver.frames.some(path));
    stalled.resolve();
    await tick();
    const { id: freshId } = receiver.frames.find(path);
    receiver.reply({ type: 'headers', id: freshId, status: 200, headers: [] });
    receiver.reply({ type: 'end', id: freshId });
    await (await fresh).arrayBuffer();
    assert.equal((await blocked).status, 502);
  }
  const count = receiver.frames.length;
  if (!input.cancelled()) {
    input.source.enqueue(Uint8Array.of(7, 9));
    input.source.close();
  }
  await tick();
  check(mode + ' sends no late upload data or end to the worker', !receiver.frames.slice(count).some(f => f.id === id && ['body', 'end'].includes(f.type)));
  if (mode === 'shutdown' && !input.cancelled()) input.controller.abort();
  assert.equal((await reply).status, 502);
  worker = receiver;
}
clearTimeout(deadline);
for (const { name, passed } of results) console.log((passed ? 'PASS ' : 'FAIL ') + name);
assert.ok(results.every(result => result.passed), 'HTTP stream lifecycle checks failed');
