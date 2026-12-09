import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function children(pid) {
  const threads = '/proc/'+pid+'/task';
  const reports = await Promise.all((await readdir(threads)).map(tid =>
    readFile(threads+'/'+tid+'/children','utf8').catch(() => '')));
  return [...new Set(reports.join(' ').trim().split(/\s+/).filter(Boolean).map(Number))];
}
// Only terminate the private database directly descended from this synthetic test's preview.
export async function recover(app) {
  const root = app.child.pid;
  let database;
  for (const worker of await children(root)) {
    for (const child of await children(worker)) {
      const file = await readlink('/proc/'+child+'/exe').catch(()=>null);
      if (file && basename(file)==='ferretdb') database = child;
    }
  }
  assert.ok(database,'Expected to find this preview’s private FerretDB child');
  const origin='http://127.0.0.1:'+app.port;
  const status=async()=> (await fetch(origin+'/__wekan/status')).json();
  const awaitPhase=async desired=>{
    const expires=Date.now()+120000;
    while(Date.now()<expires) {
      const current=await status();
      if(current.phase===desired)return;
      await delay(300);
    }
    throw new Error('Recovery did not reach '+desired);
  };
  process.kill(database,'SIGTERM');
  await awaitPhase('failed');
  const noHeader=await fetch(origin+'/__wekan/retry',{method:'POST'});
  assert.equal(noHeader.status,403);
  const retries=await Promise.all([1,2].map(()=>fetch(origin+'/__wekan/retry',{method:'POST',headers:{'X-WeKan-Retry':'1'}})));
  assert.ok(retries.every(response=>response.ok));
  await awaitPhase('ready');
  assert.equal((await (await fetch(origin+'/sockjs/info')).json()).websocket,false);
  const session = randomUUID().replaceAll('-', '');
  const xhr = origin + '/sockjs/000/' + session + '/xhr';
  const poll = async () => {
    const response = await fetch(xhr, { method: 'POST', signal: AbortSignal.timeout(9000) });
    assert.equal(response.status, 200);
    return (await response.text()).trim();
  };
  assert.equal(await poll(), 'o');
  assert.equal(await poll(), 'h', 'an idle SockJS request must finish before the native connector times out');
  console.log('PASS idle SockJS connection receives a heartbeat within the native HTTP budget.');
}
