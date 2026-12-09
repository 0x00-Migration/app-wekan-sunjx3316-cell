import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const roots = ['sqlite', 'state', 'attachments'];
const chunkBytes = 128 * 1024;
const maxManifest = 4 * 1024 * 1024;
const route = '/__wekan/checkpoint/';
const noStore = { 'cache-control':'no-store' };
const response = value => Response.json(value, {headers:noStore});
const absent = error => { if (error.code !== 'ENOENT') throw error; return []; };
async function boundedBody(request,limit) {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader(), parts = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return Buffer.concat(parts,size);
      size += value.length;
      if (size > limit) { await reader.cancel(); throw new Error('Checkpoint request exceeds its size limit'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}
async function filesAt(base, withHashes = true) {
  const files = [];
  async function visit(relative) {
    const path = join(base,relative);
    const dir = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!dir) return;
    if (!dir.isDirectory()) throw new Error('Unsupported directory in WeKan data');
    for (const entry of await readdir(path,{withFileTypes:true})) {
      const name = relative + '/' + entry.name;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) {
        const file = join(base,name);
        const entry = {name, size:(await lstat(file)).size};
        if (withHashes) entry.sha256 = await digest(file);
        files.push(entry);
      } else throw new Error('Unsupported file in WeKan data');
    }
  }
  for (const root of roots) await visit(root);
  return files;
}
function validate(files) {
  if (!Array.isArray(files) || files.length > 40000) throw new Error('Invalid checkpoint file list');
  const seen = new Set();
  for (const {name,size,sha256} of files) {
    const parts = typeof name === 'string' ? name.split('/') : [];
    if (parts.length < 2 || !roots.includes(parts[0]) || parts.some(p => !p || p === '.' || p === '..' || /[\\\x00]/.test(p)) ||
        seen.has(name) || !Number.isSafeInteger(size) || size < 0 || !/^[a-f0-9]{64}$/.test(sha256))
      throw new Error('Invalid checkpoint file');
    seen.add(name);
  }
}
async function hasUserFiles(data) {
  for (const name of roots) {
    if ((await readdir(join(data,name)).catch(absent)).length) return true;
  }
  return false;
}
// A newly bootstrapped FerretDB already contains its initialized collections
// and state.json. Neither file means an account or board was ever created.
async function isFreshDatabase(data) {
  const files = await filesAt(data,false);
  if (!files.length) return true;
  if (!files.some(file => file.name === 'sqlite/wekan.sqlite') ||
      files.some(({name}) => !['state/state.json','sqlite/wekan.sqlite','sqlite/wekan.sqlite-shm','sqlite/wekan.sqlite-wal'].includes(name))) return false;
  const moduleName = globalThis.Bun ? 'bun:sqlite' : 'node:sqlite';
  const sqlite = await import(moduleName);
  const file = join(data,'sqlite','wekan.sqlite');
  let db;
  try {
    db = sqlite.Database ? new sqlite.Database(file,{readonly:true}) : new sqlite.DatabaseSync(file,{readOnly:true});
    const lookup = db.prepare("SELECT name, table_name FROM _ferretdb_collections WHERE name IN ('users','boards')");
    let tables;
    try { tables = lookup.all(); } finally { lookup.finalize?.(); }
    return tables.length === 2 && tables.every(({name,table_name}) => {
      if (!new RegExp('^'+name+'_[a-f0-9]{8}$').test(table_name)) return false;
      const rows = db.prepare('SELECT 1 FROM "'+table_name+'" LIMIT 1');
      try { return !rows.get(); } finally { rows.finalize?.(); }
    });
  } catch { return false; }
  finally { db?.close(); }
}
export async function volatileData(path) {
  return process.platform === 'linux' && (await statfs(path)).type === 0x01021994;
}

// All control transitions run in order. Only the native window that received a
// document token can transfer bytes, and only while it owns a save or restore.
export function createCheckpoint(data, {stop, resume, persistent = false}) {
  const issued = new Map();
  let stage = 'initial', owner, folder, files, working = data, queue = Promise.resolve();
  let index = 0, position = 0;
  const marker = join(data,'wekan-workspace-v1');
  const baseFile = join(data,'wekan-private-base-v1.json');
  const dirtyFile = join(data,'wekan-private-written-v1');
  const newFile = join(data,'wekan-private-fresh-v1');
  let baseVersion = null;
  let dirty = false;
  let fresh = false;
  function noteWrite() {
    if (!dirty) { writeFileSync(dirtyFile,'1',{mode:0o600}); dirty = true; }
  }
  const restoredFolder = join(data,'checkpoint-data');
  const roster = join(data,'wekan-windows-v1.json');
  const tokenHash = token => createHash('sha256').update(token).digest('hex');
  function setWindow(id, hash, state) {
    if (persistent) {
      // Each native backend issues its own tokens, even with a shared data directory.
      issued.set(id,{hash,state});
      return;
    }
    const proposed = new Map(issued);
    proposed.set(id,{hash,state});
    const tmp = roster + '.' + randomBytes(8).toString('hex');
    try {
      writeFileSync(tmp,JSON.stringify([...proposed]),{mode:0o600,flag:'wx'});
      renameSync(tmp,roster);
      issued.set(id,{hash,state});
    } finally { rmSync(tmp,{force:true}); }
  }
  function activeCount() {
    return [...issued.values()].filter(window => window.state === 'active').length;
  }
  async function rememberVersion(value) {
    if (value !== null && (typeof value !== 'string' || !value.length || value.length > 2048))
      throw new Error('Invalid WeKan private file version');
    const tmp = baseFile + '.' + randomBytes(8).toString('hex');
    try {
      await writeFile(tmp,JSON.stringify(value),{mode:0o600,flag:'wx'});
      await rename(tmp,baseFile);
      baseVersion = value;
    } finally { await rm(tmp,{force:true}); }
  }
  async function remember(path) {
    const tmp = marker + '.' + randomBytes(8).toString('hex');
    try {
      await writeFile(tmp, path === data ? 'root' : 'checkpoint-data',{mode:0o600,flag:'wx'});
      await rename(tmp,marker);
    } finally { await rm(tmp,{force:true}); }
  }
  async function liveWorkspace() {
    const location = await readFile(marker,'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (location !== undefined) {
      const path = location === 'root' ? data : location === 'checkpoint-data' ? restoredFolder : null;
      if (!path || !(await lstat(path)).isDirectory()) throw new Error('The current WeKan workspace is unavailable');
      return path;
    }
    // Retain pre-checkpoint app data and an already-published restore if the
    // process stopped between its atomic directory rename and the marker write.
    const path = await hasUserFiles(data) ? data : await hasUserFiles(restoredFolder) ? restoredFolder : null;
    if (path) await remember(path);
    return path;
  }
  async function initialize() {
    if (persistent) {
      const live = await liveWorkspace();
      if (live) {
        working = live;
        stage = 'running';
      }
      return;
    }
    const base = await readFile(baseFile,'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (base !== undefined) baseVersion = JSON.parse(base);
    dirty = !!(await lstat(dirtyFile).catch(error => { if (error.code !== 'ENOENT') throw error; }));
    fresh = !!(await lstat(newFile).catch(error => { if (error.code !== 'ENOENT') throw error; }));
    const previous = await readFile(roster,'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (previous) {
      for (const [id,window] of JSON.parse(previous)) {
        if (!/^\d+$/.test(id) || !/^[a-f0-9]{64}$/.test(window.hash) ||
            !['issued','active','closed'].includes(window.state)) throw new Error('Invalid WeKan window roster');
        issued.set(id,window);
      }
    }
    const live = await liveWorkspace();
    if (live) {
      working = live;
      stage = issued.size && !activeCount() ? 'closed' : 'running';
    }
  }
  function register(id) {
    if (!/^\d+$/.test(id ?? '')) return null;
    if (issued.has(id)) return '';
    const token = randomBytes(32).toString('hex');
    setWindow(id,tokenHash(token),'issued');
    return token;
  }
  const running = () => stage === 'running';
  async function cancelRestore() {
    if (folder) await rm(folder,{recursive:true,force:true});
    folder = undefined;
    files = undefined;
    owner = undefined;
    stage = 'initial';
  }
  function requestWindow(req) {
    const id = req.headers.get('acde-window');
    const window = issued.get(id), token = req.headers.get('x-wekan-checkpoint');
    if (req.method !== 'POST' || !window || !/^[a-f0-9]{64}$/.test(token ?? '') || tokenHash(token) !== window.hash) return null;
    return window;
  }
  async function handle(req, url) {
    const action = url.pathname.slice(route.length);
    const id = req.headers.get('acde-window');
    const window = requestWindow(req);
    if (!window) return new Response('',{status:403});
    if (action === 'rejoin' || (action === 'join' && window.state === 'issued')) {
      setWindow(id,window.hash,'active');
      if (stage === 'closed') { stage = 'running'; resume(); }
      if (action === 'rejoin') return response({action:'ok'});
    }
    if (action === 'close' && window.state === 'issued') {
      setWindow(id,window.hash,'closed');
      return response({action:'close'});
    }
    if (issued.get(id).state !== 'active') return new Response('',{status:409});
    if (action === 'join') {
      if (stage === 'initial') {
        owner = id;
        stage = 'restore';
      }
      return response({action:running() ? 'ready' : stage === 'restore' && owner === id ? 'restore' : 'wait'});
    }
    if (action === 'close') {
      if (stage === 'restore' && owner === id) await cancelRestore();
      if (stage !== 'saving' && (activeCount() > 1 || stage === 'initial')) {
        setWindow(id,window.hash,'closed');
        return response({action:'close'});
      }
      if (running()) {
        stage = 'saving';
        owner = id;
        try {
          await stop();
          if (persistent || (baseVersion && !dirty) || (fresh && !baseVersion && await isFreshDatabase(working))) {
            setWindow(id,window.hash,'closed');
            stage = 'closed'; owner = undefined; files = undefined;
            if (!persistent) console.info('WeKan closed an unmodified workspace without replacing its private checkpoint');
            return response({action:'close'});
          }
          files = await filesAt(working);
          validate(files);
          if (Buffer.byteLength(JSON.stringify(files)) > maxManifest) throw new Error('Checkpoint manifest is too large');
        } catch (error) {
          stage = 'running'; owner = undefined; resume();
          throw error;
        }
      }
      if (stage !== 'saving' || owner !== id) return response({action:'wait'});
      return response({action:'save',files,baseVersion,recovery:'wekan-conflict-'+randomBytes(16).toString('hex')+'.bin'});
    }
    if (owner !== id) return new Response('',{status:409});
    if (stage === 'saving') {
      if (action === 'saved' || action === 'preserved' || action === 'cancel-save') {
        if (action === 'saved') {
          await rememberVersion(JSON.parse((await boundedBody(req,4096)).toString('utf8')));
          await rm(dirtyFile,{force:true}); dirty = false;
          console.info('WeKan private checkpoint committed ('+files.length+' files)');
        }
        if (action === 'preserved') console.info('WeKan preserved an independent workspace without replacing the private checkpoint');
        if (action !== 'cancel-save') setWindow(id,window.hash,'closed');
        owner = undefined; files = undefined;
        stage = activeCount() ? 'running' : 'closed';
        if (stage === 'running') resume();
        return response({action:'ok'});
      }
      if (action === 'read') {
        const file = files[Number(url.searchParams.get('index'))];
        const offset = Number(url.searchParams.get('offset'));
        if (!file || !Number.isSafeInteger(offset) || offset < 0 || offset >= file.size) throw new Error('Invalid read offset');
        const bytes = Buffer.alloc(Math.min(chunkBytes,file.size-offset));
        const input = await open(join(working,file.name),'r');
        try {
          const {bytesRead} = await input.read(bytes,0,bytes.length,offset);
          if (!bytesRead) throw new Error('Incomplete checkpoint read');
          return new Response(bytes.subarray(0,bytesRead),{headers:noStore});
        } finally { await input.close(); }
      }
    }
    if (stage === 'restore') {
      if (action === 'cancel-restore') { await cancelRestore(); return response({action:'ok'}); }
      if (action === 'begin') {
        files = JSON.parse((await boundedBody(req,maxManifest)).toString('utf8'));
        validate(files);
        if (folder) await rm(folder,{recursive:true,force:true});
        folder = await mkdtemp(join(data,'.restore-'));
        index = 0; position = 0;
        return response({action:'ok'});
      }
      if (action === 'write') {
        const file = files?.[index];
        if (!folder || !file || index !== Number(url.searchParams.get('index')) || position !== Number(url.searchParams.get('offset')))
          throw new Error('Unexpected checkpoint offset');
        const body = await boundedBody(req,chunkBytes);
        if (body.length > chunkBytes || position + body.length > file.size || (!body.length && file.size))
          throw new Error('Invalid checkpoint chunk');
        const path = join(folder,file.name);
        if (!position) await mkdir(dirname(path),{recursive:true,mode:0o700});
        const output = await open(path, position ? 'a' : 'wx', 0o600);
        try { await output.writeFile(body); } finally { await output.close(); }
        position += body.length;
        if (position === file.size) {
          if (await digest(path) !== file.sha256) throw new Error('Checkpoint file checksum mismatch');
          index++; position = 0;
        }
        return response({action:'ok'});
      }
      if (action === 'restored') {
        const version = JSON.parse((await boundedBody(req,4096)).toString('utf8'));
        if (!folder && version === null) {
          await writeFile(newFile,'1',{mode:0o600});
          fresh = true;
        }
        if (folder) {
          if (index !== files.length) throw new Error('Checkpoint data is incomplete');
          working = restoredFolder;
          await rename(folder,working);
          folder = undefined;
          console.info('WeKan private checkpoint restored ('+files.length+' files)');
        }
        await rememberVersion(version);
        await remember(working);
        files = undefined; owner = undefined; stage = 'running';
        return response({action:'ready'});
      }
    }
    return new Response('',{status:409});
  }
  return {
    tracksWrites: !persistent,
    initialize, register, running, noteWrite, get dataDir() { return working; },
    canOpenCompanion(req) { return requestWindow(req)?.state === 'issued'; },
    handle(req,url) {
      if (!url.pathname.startsWith(route)) return null;
      const result = queue.then(() => handle(req,url));
      queue = result.catch(() => {});
      return result.catch(error => new Response(error.message,{status:400,headers:noStore}));
    },
  };
}
