// Exercise the installed backend and binary protocol in a normal browser.
// For Dopame itself run acdev runtime app <package> instead.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
const project = resolve(import.meta.dirname, '..');
const pkg = process.argv[2] === '--source' ? project : resolve(process.argv[2] || '.acde');
const backend = pkg === project ? pkg : join(pkg, 'backend');
const dataDir = resolve(process.env.WEKAN_DATA_DIR || '.wekan-data');
await mkdir(dataDir, {recursive:true});
const children = new Set();
const info = { id:'wekan', os: process.platform, packageRoot: pkg, dataDir };
function spawnWorker(url, args, events) {
  const program = new URL(url);
  // Source checkout has no backend/ prefix yet. Installed packages always use their own absolute path.
  if (backend === project) args[0] = join(backend, 'workers', 'bridge.mjs');
  const child = spawn(program.protocol === 'file:' ? decodeURIComponent(program.pathname).replace(/^\/([A-Za-z]:)/, '$1') : program.pathname,
    args, {cwd:dataDir, windowsHide:true, stdio:'pipe'});
  children.add(child);
  child.stdout.on('data', bytes => events.stdout(bytes));
  child.stderr.on('data', bytes => events.stderr?.(bytes));
  child.on('error', e => events.error?.(e));
  return {
    exited: new Promise(resolve => child.on('close', (code, signal) => { children.delete(child); resolve({code,signal}); })),
    write(bytes) { return new Promise((ok, fail) => child.stdin.write(bytes, e => e ? fail(e) : ok())); },
    closeStdin() { child.stdin.end(); return Promise.resolve(); },
    terminate() { child.kill(); }
  };
}
globalThis.__wekanTestHost = {info, spawnWorker};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== 'acde:backend') return next(specifier, context);
    return { shortCircuit:true, url:'data:text/javascript,export const %7Binfo%2CspawnWorker%7D%3DglobalThis.__wekanTestHost' };
  }
});
const application = (await import(pathToFileURL(join(backend,'server.mjs')))).default;
const server = createServer(async (req, res) => {
  try {
    if (req.method==='GET' && req.url==='/app/wekan/wekan-tools.mjs') {
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
      res.end(await readFile(join(pkg,pkg === project ? 'public' : 'web','wekan-tools.mjs')));
      return;
    }
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    const request = new Request('http://acde.local' + req.url, {
      method:req.method, headers:req.headers, signal:abort.signal,
      ...(['GET','HEAD'].includes(req.method) ? {} : { body:Readable.toWeb(req), duplex:'half' })
    });
    const response = await application.fetch(request);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    if (!response.body) res.end();
    else { const stream=Readable.fromWeb(response.body); stream.on('error', () => res.destroy()); stream.pipe(res); }
  } catch (error) {
    if (!res.headersSent) res.writeHead(502);
    res.end(error.message);
  }
});
server.listen(Number(process.env.PORT || 4179),'127.0.0.1', () => console.log('WeKan preview http://127.0.0.1:' + server.address().port));
async function close() {
  server.close();
  await application.shutdown();
  const timer = setTimeout(() => { for (const child of children) child.kill(); }, 2500);
  timer.unref();
  server.closeAllConnections();
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
if (!process.stdin.isTTY) process.stdin.resume().once('end', close);
