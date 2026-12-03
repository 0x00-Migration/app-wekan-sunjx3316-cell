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
  const [a,b]=await Promise.all([install(release,data),install(release,data)]);
  assert.equal(a,b);
  assert.equal(await readFile(join(a,'index.mjs'),'utf8'),'export {}');
  await rm(join(a,'index.mjs'));
  await install(release,data);
  assert.equal(await readFile(join(a,'index.mjs'),'utf8'),'export {}');
  await writeFile(join(release,'wekan.tar.gz'),'invalid');
  const newData=join(fixture,'empty');
  await assert.rejects(install(release,newData),/damaged/);
  assert.deepEqual(await readdir(join(newData,process.platform==='win32'?'r':'runtime-cache')),[]);
  assert.equal(await readFile(join(data,'user-content.txt'),'utf8'),'persistent');
  console.log('Verified concurrent first launch, repaired incomplete cache, rejected damaged archive, preserved data.');
} finally { await rm(fixture,{recursive:true,force:true}); }
