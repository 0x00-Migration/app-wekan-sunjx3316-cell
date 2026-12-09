import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, open, readFile, stat, rename, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCheckpoint } from '../workers/checkpoint.mjs';

const root = await mkdtemp(join(tmpdir(),'wekan-checkpoint-test-'));
let privateFile = join(root,'private.bin');
const handles = new Map(), clients = new Map(), hosts = new Map(), routes = new Map(), versions = new Map();
const destination = name => name === 'wekan-checkpoint-v1.bin' ? privateFile : join(root,name);
const conflict = code => Object.assign(new Error(code),{code});
function compare(path,options) {
  const version = versions.get(path);
  if (options.create === 'new' && version) throw conflict('EEXIST');
  if (options.create === 'never' && !version) throw conflict('ENOENT');
  if (options.ifVersion !== undefined && version !== options.ifVersion) throw conflict('ECONFLICT');
}
let key = 0, maxChunk = 0, failCommit = false, manager, stopCount = 0;
const finder = {
  async writeFile(_root,name,text) { await writeFile(join(root,name),text); },
  async readText(_root,name) { return {text:await readFile(join(root,name),'utf8')}; },
  async delete(_root,name) { await rm(join(root,name)); },
  async readRange(_root,name,offset,size,options={}) {
    const path = destination(name);
    compare(path,options);
    const f = await open(path,'r');
    try {
      const b = Buffer.alloc(size);
      const {bytesRead} = await f.read(b,0,size,offset);
      return {data:b.subarray(0,bytesRead),size:(await f.stat()).size,version:versions.get(path)};
    } finally { await f.close(); }
  },
  async openWrite(_root,name,options) {
    const dest = destination(name);
    assert.ok(['new','never'].includes(options.create));
    assert.equal(options.create==='never',typeof options.ifVersion==='string');
    compare(dest,options);
    const id = ++key, path = join(root,'temp-'+id);
    handles.set(id,{file:await open(path,'wx'),path,dest,options}); return {id};
  },
  async writeChunk(id,pos,bytes) {
    maxChunk = Math.max(maxChunk,bytes.length);
    const {bytesWritten} = await handles.get(id).file.write(bytes,0,bytes.length,pos);
    assert.equal(bytesWritten,bytes.length);
  },
  async truncateWrite(id,n) { await handles.get(id).file.truncate(n); },
  async commitWrite(id) {
    if (failCommit) throw new Error('synthetic private-storage interruption');
    const h = handles.get(id);
    compare(h.dest,h.options);
    const version = String(id);
    versions.set(h.dest,version);
    await h.file.close(); await rename(h.path,h.dest); handles.delete(id);
    return {version};
  },
  async abortWrite(id) {
    const h = handles.get(id);
    await h.file.close(); await rm(h.path); handles.delete(id);
  },
};
globalThis.__wekanPrivateTest = {finder,hosts};
registerHooks({resolve(spec,ctx,next) {
  if (spec === 'acde:fs') return {shortCircuit:true,url:'data:text/javascript,export default globalThis.__wekanPrivateTest.finder'};
  if (spec === 'acde:window') {
    const id = new URL(ctx.parentURL).searchParams.get('id');
    return {shortCircuit:true,url:'data:text/javascript,export default globalThis.__wekanPrivateTest.hosts.get('+id+')'};
  }
  return next(spec,ctx);
}});
let message = '';
globalThis.document = {getElementById:() => ({set textContent(text) { message = text; }})};
globalThis.fetch = (path,init) => {
  const headers = new Headers(init.headers), token = headers.get('X-WeKan-Checkpoint');
  headers.set('acde-window',clients.get(token) || 'unknown');
  const req = new Request('http://acde.local'+path,{...init,headers});
  return (routes.get(token) || manager).handle(req,new URL(req.url));
};
async function instance(data, persistent = false) {
  await mkdir(data,{recursive:true});
  manager = createCheckpoint(data,{persistent,async stop() { stopCount++; },resume() {}});
  await manager.initialize();
}
async function appWindow(id, isolated=false) {
  const host = {
    id,
    on(_name, callback) { this.before = callback; return () => { this.before = undefined; }; },
    async close() { assert.equal(this.before(),true); this.closed = true; return true; },
  };
  hosts.set(id,host);
  const token = manager.register(String(id));
  clients.set(token,String(id));
  if (isolated) routes.set(token,manager);
  const {attach} = await import('../public/wekan-checkpoint.mjs?id='+id);
  await attach(token);
  return host;
}
async function until(check) {
  const end = Date.now()+5000;
  while (!check()) { if (Date.now()>end) throw new Error('Checkpoint timeout: '+message); await sleep(5); }
}
const bytes = Uint8Array.from({length:490000},(_,i)=>i%251);
const checksum = input => createHash('sha256').update(input).digest('hex');
try {
  const first = join(root,'first');
  await instance(first);
  const a = await appWindow(1), b = await appWindow(2);
  const denied = new Request('http://acde.local/__wekan/checkpoint/read?index=0&offset=0',{
    method:'POST',headers:{'acde-window':'2','X-WeKan-Checkpoint':(await finder.readText('private','wekan-window-1.key')).text},
  });
  assert.equal((await manager.handle(denied,new URL(denied.url))).status,403);
  assert.equal(manager.register('1'),'');
  for (const name of ['sqlite','state','attachments/photos']) await mkdir(join(first,name),{recursive:true});
  const db = new DatabaseSync(join(first,'sqlite/wekan.sqlite'));
  db.exec("CREATE TABLE cards(name TEXT); INSERT INTO cards VALUES('saved card')");
  db.close();
  await writeFile(join(first,'attachments/photos/card.png'),bytes);
  await writeFile(join(first,'state/empty'),'');
  // Native navigation may replace just the backend. Both windows keep their
  // original close handlers and credentials, without a fresh join or login.
  manager.register('77'); // A requested document that never reached its close hook.
  await instance(first);
  assert.equal(manager.running(),true);
  assert.equal(manager.register('1'),'');
  assert.equal(manager.register('2'),'');
  assert.equal(a.before(),false);
  await until(()=>a.closed);
  assert.equal(stopCount,0);
  assert.equal(manager.running(),true);
  assert.equal(b.before(),false);
  await until(()=>b.closed);
  assert.equal(stopCount,1);
  assert.equal(manager.running(),false);
  assert.ok(maxChunk<=128*1024);
  const good = await readFile(privateFile);
  // The old browser checkpoint can lag edits in the same still-live sandbox.
  // A backend replacement must retain those files even with no other process memory.
  const live = new DatabaseSync(join(first,'sqlite/wekan.sqlite'));
  live.exec("INSERT INTO cards VALUES('not yet checkpointed')");
  live.close();
  await instance(first);
  await appWindow(6);
  const stillLive = new DatabaseSync(join(manager.dataDir,'sqlite/wekan.sqlite'),{readOnly:true});
  assert.equal(stillLive.prepare('SELECT count(*) AS n FROM cards').get().n,2);
  stillLive.close();
  const restored = join(root,'after-restart');
  await instance(restored);
  const c = await appWindow(3);
  const recovered = new DatabaseSync(join(manager.dataDir,'sqlite/wekan.sqlite'),{readOnly:true});
  assert.equal(recovered.prepare('SELECT name FROM cards').get().name,'saved card');
  assert.equal(recovered.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  recovered.close();
  assert.equal(checksum(await readFile(join(manager.dataDir,'attachments/photos/card.png'))),checksum(bytes));
  assert.equal((await stat(join(manager.dataDir,'state/empty'))).size,0);
  const d = await appWindow(4);
  manager.noteWrite();
  const stopsBeforeClose = stopCount;
  failCommit = true;
  assert.equal(c.before(),false);
  assert.equal(d.before(),false);
  await until(()=>message.includes('synthetic private-storage interruption'));
  assert.deepEqual(await readFile(privateFile),good);
  assert.ok(c.closed || d.closed);
  assert.notEqual(c.closed,d.closed);
  assert.equal(stopCount,stopsBeforeClose+1);
  assert.equal(manager.running(),true);
  failCommit = false;
  const remaining = c.closed ? d : c;
  assert.equal(remaining.before(),false);
  await until(()=>remaining.closed);
  const bad = Buffer.from(good); bad[bad.length-1] ^= 1; await writeFile(privateFile,bad);
  await instance(join(root,'corrupt'));
  await assert.rejects(appWindow(5),/checksum mismatch/);
  assert.equal(manager.running(),false);
  for (const richFirst of [true,false]) {
    const suffix = richFirst ? 20 : 30;
    privateFile = join(root,'snapshot-'+suffix);
    async function freshHost(id, populated) {
      const data = join(root,'guest-'+id);
      await instance(data);
      const page = await appWindow(id,true);
      await mkdir(join(data,'sqlite'),{recursive:true});
      const database = new DatabaseSync(join(data,'sqlite','wekan.sqlite'));
      database.exec("CREATE TABLE _ferretdb_collections(name,table_name);CREATE TABLE users_5e7cc513(id);CREATE TABLE boards_7c666488(title); INSERT INTO _ferretdb_collections VALUES('users','users_5e7cc513'),('boards','boards_7c666488')");
      if (populated) {
        database.exec("INSERT INTO users_5e7cc513 VALUES(1); INSERT INTO boards_7c666488 VALUES('Retained board')");
        manager.noteWrite();
      }
      database.close();
      return page;
    }
    const rich = await freshHost(suffix,true), empty = await freshHost(suffix+1,false);
    for (const window of richFirst ? [rich,empty] : [empty,rich]) {
      assert.equal(window.before(),false);
      await until(()=>window.closed);
    }
    await instance(join(root,'reopen-'+suffix));
    await appWindow(suffix+2,true);
    const db = new DatabaseSync(join(manager.dataDir,'sqlite','wekan.sqlite'),{readOnly:true});
    assert.equal(db.prepare('SELECT title FROM boards_7c666488').get().title,'Retained board');
    db.close();
  }
  const firstBranch=manager, firstWindow=hosts.get(32);
  await instance(join(root,'separate-writer'));
  const otherWindow=await appWindow(40,true);
  for (const [writer,title] of [[manager,'Independent edit'],[firstBranch,'Primary edit']]) {
    const db = new DatabaseSync(join(writer.dataDir,'sqlite','wekan.sqlite'));
    db.prepare('INSERT INTO boards_7c666488 VALUES(?)').run(title);
    db.close(); writer.noteWrite();
  }
  assert.equal(firstWindow.before(),false); await until(()=>firstWindow.closed);
  const committed = await readFile(privateFile);
  assert.equal(otherWindow.before(),false);
  await until(()=>message.includes('saved separately as'));
  assert.deepEqual(await readFile(privateFile),committed);
  const recovery = message.split(' ').at(-1);
  assert.match(recovery,/^wekan-conflict-[a-f0-9-]+\.bin$/);
  privateFile = destination(recovery);
  await instance(join(root,'conflict-readback'));
  await appWindow(41,true);
  const branch = new DatabaseSync(join(manager.dataDir,'sqlite','wekan.sqlite'),{readOnly:true});
  assert.deepEqual(branch.prepare('SELECT title FROM boards_7c666488 ORDER BY title').all().map(r=>r.title),['Independent edit','Retained board']);
  branch.close();
  // On a persistent host, a previous image's archive is imported once. Later
  // edits live on disk, and a new backend can authorize its companion window.
  const persistent = join(root,'persistent-host');
  const migrationSource = await readFile(privateFile);
  await instance(persistent,true);
  const persistedWindow = await appWindow(50);
  const persistentDBPath = join(manager.dataDir,'sqlite','wekan.sqlite');
  const persistentDB = new DatabaseSync(persistentDBPath);
  persistentDB.prepare('INSERT INTO boards_7c666488 VALUES(?)').run('Persistent edit');
  persistentDB.close();
  manager.noteWrite();
  const persistentOwner = manager;
  await instance(persistent,true);
  const companionToken = manager.register('50');
  assert.match(companionToken,/^[a-f0-9]{64}$/);
  const link = new Request('http://acde.local/__wekan/companion/setup',{
    method:'POST',headers:{'acde-window':'50','X-WeKan-Checkpoint':companionToken},
  });
  assert.equal(manager.canOpenCompanion(link),true);
  assert.equal(manager.canOpenCompanion(new Request(link,{headers:{'acde-window':'51','X-WeKan-Checkpoint':companionToken}})),false);
  manager = persistentOwner;
  assert.equal(persistedWindow.before(),false);
  await until(()=>persistedWindow.closed);
  assert.deepEqual(await readFile(privateFile),migrationSource);
  await instance(persistent,true);
  await appWindow(51);
  assert.equal(join(manager.dataDir,'sqlite','wekan.sqlite'),persistentDBPath);
  const persistentRetained=new DatabaseSync(persistentDBPath,{readOnly:true});
  assert.equal(persistentRetained.prepare("SELECT count(*) AS n FROM boards_7c666488 WHERE title='Persistent edit'").get().n,1);
  persistentRetained.close();
  console.log('Persistent data survives reopening, companion tokens stay scoped to their backend, and the imported archive is preserved.');
  console.log('Independent fresh and populated hosts close in either order; a competing edited database survives in a separately restorable archive.');
  console.log('Restored live window credentials, simultaneous close, real SQLite and multi-chunk attachment restore, failed commit retry, and corrupt-checkpoint rejection passed.');
} finally { await rm(root,{recursive:true,force:true,maxRetries:3}); }
