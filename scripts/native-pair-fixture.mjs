import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// This wrapper is installed only in the disposable package. It synchronizes
// the windows and gives the fixture names. All edits go through the WeKan UI.
function pairedBackend(app, scriptPath) {
  const roles = new Map()
  const ready = new Set()
  const run = Date.now().toString(36)
  return {
    ...app,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/__review/pair') {
        const id = url.searchParams.get('window')
        if (!roles.has(id)) roles.set(id, roles.size ? 'reader' : 'writer')
        if (url.searchParams.get('phase') === 'ready') ready.add(id)
        return Response.json({role:roles.get(id), both:ready.size === 2,
          list:'协作列 ' + run, card:'共同卡片 ' + run})
      }
      const reply = await app.fetch(request)
      if (request.method !== 'GET' || reply.status !== 200 ||
          !reply.headers.get('content-type')?.includes('text/html')) return reply
      const html = await reply.text()
      const headers = new Headers(reply.headers)
      headers.delete('content-length')
      const body = html.includes('/__wekan/status') ? html : html.replace(/<\/body>/i,
        `<script type="module" src="${scriptPath}"></script></body>`)
      return new Response(body, {status:reply.status, headers})
    }
  }
}

export async function configureNativePair(pkg, backend, testEntry) {
  const manifestFile = path.join(pkg, 'package.json')
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
  const app = manifest.acde.apps[0]
  assert.equal(app.multiple, true, 'The installed WeKan manifest allows multiple windows')
  assert.equal(app.backend.lifetime, 'app', 'The installed backend is shared by the windows')
  const appAsset = manifest.acde.assets['/app/' + app.id + '/']?.[0]
  assert.ok(appAsset, 'The copied package has a local app asset directory')
  const assetDir = path.resolve(pkg, appAsset)
  assert.ok(assetDir.startsWith(pkg + path.sep), 'The test asset must belong to the copied package')
  const probeName = '__review-native-pair.mjs'
  const probe = await readFile(new URL('./native-board-pair.mjs', import.meta.url))
  await writeFile(path.join(assetDir, probeName), probe)
  const source = 'import app from ' + JSON.stringify('./' + path.basename(backend)) + '\n' +
    'export default (' + pairedBackend.toString() + ')(app, ' + JSON.stringify('/' + probeName) + ')\n'
  await writeFile(path.join(path.dirname(backend), testEntry), source)
  const id = 'wekan-pair-qa-' + process.pid
  const dir = 'native-pair-desktop'
  manifest.acde.desktops = [{id, name:'WeKan native collaboration test', entry:dir + '/index.html'}]
  manifest.acde.assets['/desktop/' + id + '/'] = [dir]
  await mkdir(path.join(pkg, dir))
  const appId = JSON.stringify(app.id)
  const desktop = [
    '<!doctype html><meta charset="utf-8"><title>WeKan collaboration test</title><script type="module">',
    'import {open} from "acde:open"',
    'const first = await open(' + appId + ')',
    'console.log("WK_PAIR_FIRST_WINDOW " + first.window)',
    '</script>'
  ].join('\n')
  await writeFile(path.join(pkg, dir, 'index.html'), desktop)
  await writeFile(manifestFile, JSON.stringify(manifest))
  return id
}

export function verifyNativePair(markers) {
  const first = markers.find(line => line.startsWith('WK_PAIR_FIRST_WINDOW '))
  assert.ok(first, 'The desktop launched the first window')
  assert.ok(!markers.some(line => line.startsWith('WK_PAIR_FAIL')), 'A native window reported a failed step')
  const results = markers.map(line => /^WK_PAIR_CARD (\d+) (writer|reader) (.+)$/.exec(line)).filter(Boolean)
  assert.equal(results.length, 2, 'Both native windows must observe the card')
  const ids = results.map(match => match[1]).sort()
  assert.notEqual(ids[0], ids[1], 'The board toolbar opened a distinct second window')
  assert.equal(results.find(match => match[2] === 'writer')[1], first.slice('WK_PAIR_FIRST_WINDOW '.length))
  const boardPaths = markers.map(line => /^WK_PAIR_BOARD_PATH (\d+) (.+)$/.exec(line)).filter(Boolean)
  assert.deepEqual(boardPaths.map(match => match[1]).sort(), ids)
  assert.equal(boardPaths[0][2], boardPaths[1][2], 'Both native windows opened the exact same board path')
  assert.deepEqual(results.map(match => match[2]).sort(), ['reader','writer'])
  assert.equal(results[0][3], results[1][3], 'Both windows must render the same card title')
  const fonts = markers.map(line => /^WK_PAIR_FONT (\d+) (writer|reader)$/.exec(line)).filter(Boolean)
  assert.deepEqual(fonts.map(match => [match[1], match[2]]).sort(),
    results.map(match => [match[1], match[2]]).sort(), 'Both windows must load the list font')
}
