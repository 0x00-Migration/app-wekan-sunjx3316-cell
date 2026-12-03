import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
  console.log('Verified first-launch and repair phases, silent cache reuse, rejection before extraction, and preserved data.');
} finally { await rm(fixture,{recursive:true,force:true}); }
