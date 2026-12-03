import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { finished } from 'node:stream/promises'
import { configureNativePair, verifyNativePair } from './native-pair-fixture.mjs'

// Usage: node verify-native-forms.mjs <unpacked-WeKan-package> [evidence-directory] [--pair]
// The default command is acdev runtime. On Windows set ACDE_BINARY to acde.exe.
const source = path.resolve(process.argv[2] || '.acde')
const evidence = path.resolve(process.argv[3] || 'wekan-native-results')
const working = await mkdtemp(path.join(tmpdir(), 'wk-form-'))
const pkg = path.join(working, 'package')
await mkdir(evidence, {recursive:true})
await cp(source, pkg, {recursive:true})
const manifestFile = path.join(pkg, 'package.json')
const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
assert.equal(manifest.acde.apps.length, 1, 'Expected a stand-alone WeKan package')
const app = manifest.acde.apps[0]
const route = app.backend.entry
const prefix = Object.keys(manifest.acde.assets)
  .filter(key => route.startsWith(key)).sort((left, right) => right.length - left.length)[0]
assert.ok(prefix, 'No packaged backend route')
const backend = path.resolve(pkg, manifest.acde.assets[prefix][0], route.slice(prefix.length))
assert.ok(backend.startsWith(pkg + path.sep), 'The backend must belong to the copied package')
const probe = await readFile(new URL('./native-form-check.js', import.meta.url), 'utf8')
const testEntry = 'native-form-qa.mjs'
const wrapper = `import app from ${JSON.stringify('./' + path.basename(backend))};
const script = ${JSON.stringify(probe)};
export default {
  ...app,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/__review/native-form-check.js') {
      return new Response(script, {headers: {'content-type': 'text/javascript; charset=utf-8'}});
    }
    const reply = await app.fetch(request);
    if (request.method !== 'GET' || reply.status !== 200 || !reply.headers.get('content-type')?.includes('text/html')) return reply;
    const html = await reply.text();
    const headers = new Headers(reply.headers);
    headers.delete('content-length');
    const body = html.includes('/__wekan/status') ? html : html.replace(/<\\/body>/i, '<script defer src="/__review/native-form-check.js"></script></body>');
    return new Response(body, {status: reply.status, headers});
  }
};`
await writeFile(path.join(path.dirname(backend), testEntry), wrapper)
app.backend.entry = path.posix.join(path.posix.dirname(route), testEntry)
const originalId = app.id
app.id = 'wekan-form-qa-' + process.pid
manifest.name = app.id
const remapped = JSON.stringify(manifest).replaceAll('/app/' + originalId + '/', '/app/' + app.id + '/')
await writeFile(manifestFile, remapped)

const env = { ...process.env, ACDE_HEADLESS:'1', XDG_DATA_HOME:path.join(working,'data'),
  XDG_CONFIG_HOME:path.join(working,'config'), XDG_CACHE_HOME:path.join(working,'cache') }
const runtime = process.env.ACDE_BINARY || 'acdev'
const runtimeArgs = process.env.ACDE_BINARY ? [] : ['runtime']
if (!env.XDG_RUNTIME_DIR) {
  env.XDG_RUNTIME_DIR = path.join(working,'runtime')
  await mkdir(env.XDG_RUNTIME_DIR, {mode:0o700})
}
const seconds = Number(process.env.WEKAN_NATIVE_SECONDS || 270)
assert.ok(Number.isInteger(seconds) && seconds > 45, 'WEKAN_NATIVE_SECONDS must exceed 45')
const firstSeconds = Number(process.env.WEKAN_NATIVE_CREATE_SECONDS ||
  (process.platform === 'win32' ? Math.max(seconds, 480) : seconds))
assert.ok(Number.isInteger(firstSeconds) && firstSeconds > 45, 'WEKAN_NATIVE_CREATE_SECONDS must exceed 45')
const cases = [
  ['create',['registered using original form','registered native action handlers','created and opened named board']],
  ['reopen',['reopened saved board','loaded offline font for the saved title']]
]
if (process.argv.slice(4).includes('--pair')) cases.push(['pair',[]])
for (const [name, expected] of cases) {
  let target = ['app', pkg]
  if (name === 'pair') {
    const desktop = await configureNativePair(pkg, backend, testEntry)
    env.ACDE_PATH = pkg
    target = ['desktop', desktop]
  }
  const image = path.join(evidence, name + '.png')
  const duration = name === 'create' ? firstSeconds : seconds
  const log = createWriteStream(path.join(evidence, name + '.log'))
  const written = finished(log)
  const child = spawn(runtime, [...runtimeArgs,...target,'--seconds',String(duration),'--shot',image,
    '--shot-after',String((duration - 8) * 1000)], {env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  const markers = []
  for (const stream of [child.stdout,child.stderr]) {
    createInterface({input:stream}).on('line', line => {
      log.write(line + '\n')
      const offset = line.search(/WEKAN_FORM_|WK_PAIR/)
      if (offset === -1) return
      const entry = line.slice(offset)
      markers.push(entry)
      console.log(name, entry)
    })
  }
  let exit
  try {
    exit = await new Promise((resolve,reject) => {
      child.on('error',reject)
      child.on('close',resolve)
    })
  } finally {
    log.end()
    await written
  }
  await writeFile(path.join(evidence,name + '.txt'), markers.join('\n') + '\n')
  assert.equal(exit,0,name + ' process exit')
  if (name === 'pair') verifyNativePair(markers)
  for (const assertion of expected)
    assert.ok(markers.includes('WEKAN_FORM_CHECK ' + assertion), name + ': ' + assertion)
  assert.ok(!markers.some(item=>item.startsWith('WEKAN_FORM_CHECK failed')),name + ': no UI timeout')
}
// Only this run's mkdtemp directory contains the instrumented package and account.
assert.equal(path.dirname(working), path.resolve(tmpdir()))
await rm(working,{recursive:true,force:true,maxRetries:3})
