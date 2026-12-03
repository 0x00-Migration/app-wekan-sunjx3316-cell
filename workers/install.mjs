import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

async function ready(bundle, commit) {
  try {
    const source = (await readFile(join(bundle,'wekan-commit.txt'),'utf8')).trim();
    if (source !== commit) return false;
    await access(join(bundle,'index.mjs'));
    await access(join(bundle,'programs/server/npm/node_modules/meteor/fetch/node_modules/node-fetch/lib/index.js'));
    return true;
  } catch { return false; }
}
export async function install(runtime, data) {
  const {commit,payloadSHA256} = JSON.parse(await readFile(join(runtime,'upstream.json'),'utf8'));
  if (!/^[0-9a-f]{64}$/.test(payloadSHA256)) throw new Error('Invalid packaged WeKan checksum');
  const cache = join(data,'runtime-cache');
  const target = join(cache,payloadSHA256);
  const bundle = join(target,'bundle');
  if (await ready(bundle,commit)) return bundle;
  await mkdir(cache,{recursive:true,mode:0o700});
  const stage = await mkdtemp(join(cache,'.extract-'));
  try {
    const bytes = await Bun.file(join(runtime,'wekan.tar.gz')).bytes();
    if (createHash('sha256').update(bytes).digest('hex') !== payloadSHA256)
      throw new Error('Packaged WeKan archive is damaged. Reinstall the application.');
    await new Bun.Archive(bytes).extract(stage);
    if (!await ready(join(stage,'bundle'),commit)) throw new Error('WeKan archive is incomplete.');
    try { await rename(stage,target); }
    catch (error) {
      // A second window or process may have completed the same immutable install.
      if (!await ready(bundle,commit)) throw error;
    }
    return bundle;
  } finally { await rm(stage,{recursive:true,force:true}); }
}
