import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
async function discardInterrupted(cache) {
  for (const entry of await readdir(cache,{withFileTypes:true})) {
    const match = /^\.extract-(\d+)-[a-zA-Z0-9]+$/.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    try { process.kill(Number(match[1]),0); }
    catch (error) {
      if (error.code === 'ESRCH') await rm(join(cache,entry.name),{recursive:true,force:true});
    }
  }
}
export async function install(runtime, data, report = () => {}) {
  const {commit,payloadSHA256} = JSON.parse(await readFile(join(runtime,'upstream.json'),'utf8'));
  if (!/^[0-9a-f]{64}$/.test(payloadSHA256)) throw new Error('Invalid packaged WeKan checksum');
  const windows = process.platform === 'win32';
  // LoadLibrary still limits some native add-ons to MAX_PATH on Windows.
  // Keep the cache prefix short and validate the full checksum in a separate marker.
  const cache = join(data,windows ? 'r' : 'runtime-cache');
  const target = join(cache,windows ? payloadSHA256.slice(0,12) : payloadSHA256);
  const bundle = join(target,'bundle');
  const complete = async () => await ready(bundle,commit) && (!windows ||
    (await readFile(join(target,'.payload'),'utf8').catch(() => '')) === payloadSHA256);
  if (await complete()) return bundle;
  await mkdir(cache,{recursive:true,mode:0o700});
  if (windows) {
    const legacy = join(data,'runtime-cache',payloadSHA256);
    if (await ready(join(legacy,'bundle'),commit)) {
      try {
        await writeFile(join(legacy,'.payload'),payloadSHA256);
        await rename(legacy,target);
        return bundle;
      } catch { if (await complete()) return bundle; }
    }
  }
  await discardInterrupted(cache);
  const stage = await mkdtemp(join(cache,'.extract-'+process.pid+'-'));
  try {
    await report('verify');
    const bytes = await Bun.file(join(runtime,'wekan.tar.gz')).bytes();
    if (createHash('sha256').update(bytes).digest('hex') !== payloadSHA256)
      throw new Error('Packaged WeKan archive is damaged. Reinstall the application.');
    await report('extract');
    await new Bun.Archive(bytes).extract(stage);
    if (!await ready(join(stage,'bundle'),commit)) throw new Error('WeKan archive is incomplete.');
    if (windows) await writeFile(join(stage,'.payload'),payloadSHA256);
    try { await rename(stage,target); }
    catch (error) {
      // A second window or process may have completed the same immutable install.
      if (!await complete()) {
        if (!['EEXIST','ENOTEMPTY','EPERM'].includes(error.code)) throw error;
        const incomplete = join(cache,'.incomplete-'+randomUUID());
        await rename(target,incomplete);
        try { await rename(stage,target); }
        catch (other) { if (!await complete()) throw other; }
        finally { await rm(incomplete,{recursive:true,force:true}); }
      }
    }
    return bundle;
  } finally { await rm(stage,{recursive:true,force:true}); }
}
