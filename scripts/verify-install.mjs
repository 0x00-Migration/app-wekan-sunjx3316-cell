import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { install } from '../workers/install.mjs';
const fixture=await mkdtemp(join(tmpdir(),'wekan-install-test-'));
try {
  const release=join(fixture,'release'), data=join(fixture,'data'), commit='fixture';
  await mkdir(release);
  await mkdir(data);
  await writeFile(join(data,'user-content.txt'),'persistent');
  const archive=new Bun.Archive({
    'bundle/wekan-commit.txt':commit, 'bundle/index.mjs':'export {}',
    'bundle/programs/server/npm/node_modules/meteor/fetch/node_modules/node-fetch/lib/index.js':'ok'
  },{compress:'gzip'});
  const bytes=await archive.bytes();
  const hash=createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(release,'wekan.tar.gz'),bytes);
  await writeFile(join(release,'upstream.json'),JSON.stringify({commit,payloadSHA256:hash}));
  const builtRelease = join(fixture, 'package', 'backend', 'workers', 'release');
  const engine = join(builtRelease, 'meteor', 'bundle');
  const nested = join(engine, 'programs/server/npm/node_modules/meteor/fetch/node_modules/node-fetch/lib');
  await mkdir(nested, {recursive:true});
  await writeFile(join(nested,'index.js'), 'ok');
  await writeFile(join(engine,'wekan-commit.txt'),commit);
  await writeFile(join(engine,'index.mjs'),'export {}');
  await writeFile(join(builtRelease, 'upstream.json'), JSON.stringify({
    commit, payloadSHA256:hash, layout:'packaged-tree',
  }));
  for (let pass = 0; pass < 2; pass++) {
    const phases = [];
    const bundle = await install(builtRelease, data, phase => phases.push(phase));
    assert.equal(bundle, engine);
    assert.deepEqual(phases, []);
    assert.deepEqual(await readdir(data), ['user-content.txt'], 'Direct startup must leave user data intact');
  }
  await rm(join(nested,'index.js'));
  await assert.rejects(install(builtRelease, data), /installed WeKan engine is incomplete/);
  assert.deepEqual(await readdir(data), ['user-content.txt']);
  const firstLaunches = [[], []];
  const [a,b]=await Promise.all(firstLaunches.map(phases => install(release,data,phase => phases.push(phase))));
  assert.equal(a,b);
  assert.ok(firstLaunches.some(phases => phases.length), 'First launch must report its installation work');
  for (const phases of firstLaunches) {
    if (phases.length) assert.deepEqual(phases, ['verify', 'extract']);
  }
  assert.equal(await readFile(join(a,'index.mjs'),'utf8'),'export {}');
  await rm(join(a,'index.mjs'));
  const repair = [];
  await install(release,data,phase => repair.push(phase));
  assert.deepEqual(repair, ['verify', 'extract']);
  assert.equal(await readFile(join(a,'index.mjs'),'utf8'),'export {}');
  const cancelledData = join(fixture,'cancelled');
  const cancellation = new AbortController();
  await assert.rejects(install(release,cancelledData,phase => {
    if (phase === 'extract') cancellation.abort();
  },cancellation.signal), /Startup cancelled/);
  assert.deepEqual(await readdir(join(cancelledData,process.platform==='win32'?'r':'runtime-cache')),[]);
  const changedData = join(fixture,'changed');
  const archivePath = join(release,'wekan.tar.gz');
  await assert.rejects(install(release,changedData,phase => {
    if (phase === 'extract') return appendFile(archivePath,'changed after verification');
  }), /damaged/);
  assert.deepEqual(await readdir(join(changedData,process.platform==='win32'?'r':'runtime-cache')),[]);
  if (process.platform === 'linux') {
    await writeFile(archivePath,bytes);
    const tools = join(fixture,'tools');
    await mkdir(tools);
    const tar = join(tools,'tar');
    await writeFile(tar,'#!/bin/sh\nprintf partial > "$4/unexpected.txt"\nexit 2\n',{mode:0o700});
    const path = process.env.PATH;
    try {
      process.env.PATH = tools;
      assert.equal(Bun.which('tar',{PATH:process.env.PATH}),tar);
      const restored = await install(release,join(fixture,'fallback'));
      assert.equal(await readFile(join(restored,'index.mjs'),'utf8'),'export {}');
      await assert.rejects(readFile(join(restored,'..','unexpected.txt')),{code:'ENOENT'});
    } finally {
      process.env.PATH = path;
    }
  }
  await writeFile(join(release,'wekan.tar.gz'),'invalid');
  const cached = [];
  assert.equal(await install(release,data,phase => cached.push(phase)), a);
  assert.deepEqual(cached, [], 'A complete cache must skip archive verification and extraction');
  const newData=join(fixture,'empty');
  const damaged = [];
  await assert.rejects(install(release,newData,phase => damaged.push(phase)),/damaged/);
  assert.deepEqual(damaged, ['verify'], 'A damaged archive must never reach extraction');
  assert.deepEqual(await readdir(join(newData,process.platform==='win32'?'r':'runtime-cache')),[]);
  assert.equal(await readFile(join(data,'user-content.txt'),'utf8'),'persistent');
  console.log('Verified first-launch and repair phases, silent cache reuse, archive integrity, and preserved data.');
} finally { await rm(fixture,{recursive:true,force:true}); }
