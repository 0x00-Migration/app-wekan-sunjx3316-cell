import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function ensureInstallActive(signal) {
  if (signal?.aborted) throw new Error('Startup cancelled');
}

function extractWithTar(tar, fd, stage, signal) {
  // The build accepts only regular files and directories in this checksum-verified archive.
  const env = { ...process.env };
  delete env.TAR_OPTIONS;
  delete env.GZIP;
  return new Promise((resolve, reject) => {
    const child = spawn(tar, ['-xzf', '-', '-C', stage, '--no-same-owner', '--no-same-permissions'], {
      env, stdio: [fd, 'ignore', 'inherit'],
    });
    const cancel = () => child.kill();
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', error => {
      signal?.removeEventListener('abort', cancel);
      if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) resolve(false);
      else reject(error);
    });
    child.once('close', code => {
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) reject(new Error('Startup cancelled'));
      else resolve(code === 0);
    });
  });
}

async function unpack(path, stage, expected, report, signal) {
  await report('verify');
  ensureInstallActive(signal);
  const file = await open(path, 'r');
  const damaged = () => new Error('Packaged WeKan archive is damaged. Reinstall the application.');
  try {
    const before = await file.stat({ bigint: true });
    const checkUnchanged = async () => {
      const now = await file.stat({ bigint: true });
      if (now.size !== before.size || now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs)
        throw damaged();
    };
    const tar = process.platform === 'linux' ? Bun.which('tar', { PATH: process.env.PATH ?? '' }) : null;
    const hash = createHash('sha256');
    let bytes;
    if (tar) {
      // Positional reads preserve offset zero for tar, which inherits the same open file.
      const block = Buffer.allocUnsafe(1024 * 1024);
      let position = 0;
      for (;;) {
        ensureInstallActive(signal);
        const { bytesRead } = await file.read(block, 0, block.length, position);
        if (bytesRead === 0) break;
        hash.update(block.subarray(0, bytesRead));
        position += bytesRead;
      }
    } else {
      bytes = await file.readFile();
      hash.update(bytes);
    }
    if (hash.digest('hex') !== expected) throw damaged();

    await report('extract');
    await checkUnchanged();
    ensureInstallActive(signal);
    if (!tar || !await extractWithTar(tar, file.fd, stage, signal)) {
      ensureInstallActive(signal);
      if (!bytes) {
        // A restricted host may start tar but deny its gzip subprocess. Discard any partial output.
        await checkUnchanged();
        await rm(stage,{recursive:true,force:true});
        await mkdir(stage,{mode:0o700});
        bytes = await readFile(path);
        if (createHash('sha256').update(bytes).digest('hex') !== expected) throw damaged();
      }
      await new Bun.Archive(bytes).extract(stage);
    }
    await checkUnchanged();
  } finally {
    await file.close();
  }
}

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
export async function install(runtime, data, report = () => {}, signal) {
  const {commit,payloadSHA256,layout} = JSON.parse(await readFile(join(runtime,'upstream.json'),'utf8'));
  if (!/^[0-9a-f]{64}$/.test(payloadSHA256)) throw new Error('Invalid packaged WeKan checksum');
  if (layout === 'packaged-tree') {
    ensureInstallActive(signal);
    const bundle = join(runtime,'meteor','bundle');
    if (!await ready(bundle,commit))
      throw new Error('The installed WeKan engine is incomplete. Reinstall the application.');
    return bundle;
  }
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
    await unpack(join(runtime,'wekan.tar.gz'),stage,payloadSHA256,report,signal);
    if (!await ready(join(stage,'bundle'),commit)) throw new Error('WeKan archive is incomplete.');
    if (windows) await writeFile(join(stage,'.payload'),payloadSHA256);
    ensureInstallActive(signal);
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
