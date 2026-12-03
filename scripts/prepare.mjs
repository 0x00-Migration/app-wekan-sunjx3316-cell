import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const platform = process.env.WEKAN_PLATFORM || process.platform;
const commit = 'b4d1da83d60a3aeae280f8a31df1feb59f775387';
const windows = platform === 'win32';
if (!['linux', 'win32'].includes(platform) || process.arch !== 'x64') {
  throw new Error('WeKan v13.37 is packaged for Linux x64 and Windows x64.');
}
const bundle = 'wekan-13.37-bun-' + (windows ? 'windows' : 'linux') + '-x64.zip';
const database = windows ? 'ferretdb-sqlite-win64.exe' : 'ferretdb-sqlite-amd64';
const assets = [
  ['https://github.com/wekan/wekan/releases/download/v13.37/' + bundle,
    windows ? '8e00179a4316f675da189bbd81f704f232685fba2d207215dfcfce4dc51b0761' : '6d619733898268cc62ca682869468fb00d0b60bb8dfe40207bf589ff7cb7a42a'],
  ['https://github.com/wekan/FerretDB/releases/download/v1.117.0/' + database,
    windows ? '198c3b43f5f215c8f472cb86f166196d2d508d6e0659aafb835f9e5c796b5d0f' : '2575e7eccdb82fb194cc71f0f273f5c6c01fac84dbf4897432a326f1b90b4461']
];
const runtime = join(root, 'workers', 'release');
const stamp = JSON.stringify({platform, commit, assets}, null, 2);
const current = await readFile(join(runtime, 'upstream.json'), 'utf8').then(JSON.parse).catch(() => null);
if (current?.sources === stamp && await digest(join(runtime,'wekan.tar.gz')) === current.payloadSHA256) {
  console.log('Pinned WeKan runtime is ready.');
  process.exit(0);
}
if (current !== null) throw new Error('A different runtime is already staged. Use a fresh checkout for this platform.');
const cache = resolve(process.env.WEKAN_DOWNLOAD_CACHE || join(root, '.asset-cache'));
await mkdir(cache, { recursive: true });

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function acquire([url, expected]) {
  const dest = join(cache, basename(url));
  const prior = await digest(dest).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (prior === expected) return dest;
  if (prior) throw new Error('SHA-256 mismatch: ' + dest);
  const partial = dest + '.' + randomUUID() + '.part';
  try {
    console.log('Downloading ' + url);
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(url + ' returned HTTP ' + response.status);
    await pipeline(response.body, createWriteStream(partial, { flags: 'wx' }));
    if (await digest(partial) !== expected) throw new Error('SHA-256 mismatch: ' + url);
    await rename(partial, dest);
    return dest;
  } finally {
    await rm(partial, { force: true });
  }
}
const [zip, db] = await Promise.all(assets.map(acquire));
const stage = await mkdtemp(join(dirname(runtime), '.runtime-staging-'));
try {
  const extraction = process.platform === 'win32'
    ? spawnSync('tar.exe', ['-xf', zip, '-C', stage], { stdio: 'inherit' })
    : spawnSync('unzip', ['-q', zip, '-d', stage], { stdio: 'inherit' });
  if (extraction.error || extraction.status !== 0) throw extraction.error || new Error('WeKan extraction failed');
  const revision = (await readFile(join(stage, 'bundle', 'wekan-commit.txt'), 'utf8')).trim();
  if (revision !== commit) throw new Error('Unexpected WeKan revision: ' + revision);
  const bun = windows ? 'bun.exe' : 'bun';
  await rename(join(stage, 'bundle', bun), join(stage, bun));
  // The native acdev asset copier skips directories named node_modules. Keep the
  // entire verified Meteor tree in one tar payload. Embedded Bun extracts it offline.
  const archive = join(stage,'wekan.tar.gz');
  const packed = spawnSync(process.platform === 'win32' ? 'tar.exe' : 'tar',
    ['-czf', archive, '-C', stage, 'bundle'], {stdio:'inherit'});
  if (packed.error || packed.status !== 0) throw packed.error || new Error('Archiving WeKan failed');
  const payloadSHA256 = await digest(archive);
  await rm(join(stage,'bundle'),{recursive:true,force:true});
  await copyFile(db, join(stage, windows ? 'ferretdb.exe' : 'ferretdb'));
  if (!windows) {
    await chmod(join(stage, 'ferretdb'), 0o755);
    await chmod(join(stage, bun), 0o755);
  }
  await writeFile(join(stage, 'upstream.json'), JSON.stringify({sources:stamp,commit,payloadSHA256},null,2));
  await rename(stage, runtime);
  console.log('Prepared WeKan v13.37 and FerretDB v1.117.0 (' + platform + '-x64).');
} finally {
  await rm(stage, { recursive: true, force: true });
}
