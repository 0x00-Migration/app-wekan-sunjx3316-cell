import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';

const media = new Map(Object.entries({
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
}));

export function staticCompanionAssets(packageRoot) {
  const bundle = resolve(packageRoot, 'backend/workers/release/meteor/bundle/programs');
  const items = new Map();
  const programs = ['web.browser', 'web.browser.legacy'];
  const ready = Promise.all(programs.map(async program => {
    const directory = resolve(bundle, program);
    const index = await readFile(resolve(directory, 'program.json'), 'utf8').then(JSON.parse, () => null);
    for (const item of index?.manifest || []) {
      if (typeof item.url !== 'string' || !item.url.startsWith('/') || typeof item.path !== 'string') continue;
      const path = resolve(directory, item.path);
      const filename = relative(directory, path);
      if (isAbsolute(filename) || /^\.\.(?:\/|$)/.test(filename)) continue;
      const url = new URL(item.url, 'http://acde.local');
      const type = media.get(extname(path));
      if (url.origin === 'http://acde.local' && type) items.set(url.pathname, { path, type });
    }
  }));
  items.set('/__wekan/unifont-17.0.05.otf', {
    path: resolve(bundle, 'server/assets/app/fonts/unifont/unifont-17.0.05.otf'),
    type: 'font/otf',
  });
  return async function find(request, url) {
    if (!['GET', 'HEAD'].includes(request.method) || request.headers.has('range')) return null;
    await ready;
    const asset = items.get(url.pathname);
    if (!asset) return null;
    try {
      const size = (await stat(asset.path)).size;
      return new Response(request.method === 'HEAD' ? null : await readFile(asset.path), {
        headers: { 'content-type': asset.type, 'content-length': String(size), 'cache-control': 'no-cache' },
      });
    } catch { return null; }
  };
}
