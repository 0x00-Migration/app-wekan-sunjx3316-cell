import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = fileURLToPath(new URL('../workers/', import.meta.url));
const fixture = await mkdtemp(join(tmpdir(), 'wekan-cancel-'));
const worker = join(fixture, 'workers');
const release = join(worker, 'release');
const data = join(fixture, 'user');
try {
  await mkdir(release, { recursive: true });
  for (const name of ['install.mjs', 'services.mjs']) {
    await copyFile(join(source, name), join(worker, name));
  }
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const name of ['bun' + suffix, 'ferretdb' + suffix]) {
    const from = join(source, 'release', name);
    const to = join(release, name);
    try { await link(from, to); }
    catch (error) {
      if (!['EXDEV', 'EPERM', 'ENOSYS', 'EACCES'].includes(error.code)) throw error;
      await copyFile(from, to);
    }
  }
  // If the regression returns, this board process records the launch and exits
  // on its own. The database is the same FerretDB binary used by the package.
  const board = `import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    writeFileSync(join(process.env.WRITABLE_PATH, 'board-started'), 'started');`;
  const bytes = await new Bun.Archive({
    'bundle/wekan-commit.txt': 'fixture',
    'bundle/index.mjs': board,
    'bundle/programs/server/npm/node_modules/meteor/fetch/node_modules/node-fetch/lib/index.js': 'export {}',
  }, { compress: 'gzip' }).bytes();
  await writeFile(join(release, 'wekan.tar.gz'), bytes);
  await writeFile(join(release, 'upstream.json'), JSON.stringify({
    commit: 'fixture', payloadSHA256: createHash('sha256').update(bytes).digest('hex'),
  }));
  const { startServices } = await import(pathToFileURL(join(worker, 'services.mjs')).href);
  const controller = new AbortController();
  const phases = [];
  await assert.rejects(startServices(data, 'http://acde.local', controller.signal, async phase => {
    phases.push(phase);
    if (phase === 'board') {
      controller.abort();
      await delay(120);
    }
  }), /Startup cancelled/);
  assert.deepEqual(phases, ['verify', 'extract', 'database', 'board']);
  const marker = join(data, 'attachments', 'board-started');
  // Startup may already have rejected by the time a late child enters its JS entry.
  for (let i = 0; i < 30; i++) {
    await assert.rejects(readFile(marker), { code: 'ENOENT' }, 'Started a board after cancellation');
    await delay(50);
  }
  console.log('Verified that cancelling after FerretDB readiness cannot launch the board.');
} finally {
  await rm(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
