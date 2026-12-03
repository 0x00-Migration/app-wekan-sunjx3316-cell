import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { recover } from './recovery.mjs';

const pkg = process.argv[2] === '--source' ? '--source' : resolve(process.argv[2] || '.acde');
const directory = await mkdtemp(join(tmpdir(),'wekan-acceptance-'));
const results = resolve(process.env.WEKAN_RESULTS || 'test-results');
await mkdir(results,{recursive:true});
function startProcess(args, env, options={}) {
  const child=spawn(process.execPath,args,{env:{...process.env,...env},windowsHide:true,...options});
  const finished=new Promise((ok,fail)=>{
    child.on('error',fail);
    child.on('exit',(code,signal)=>ok({code,signal}));
  });
  return {child,finished};
}
async function start(data) {
  const proc=startProcess(['scripts/preview.mjs',pkg],{WEKAN_DATA_DIR:data,PORT:'0',WEKAN_CONTROL_STDIN:'1'},{stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:proc.child.stdout});
  const origin=await new Promise((ok,fail)=>{
    const timer=setTimeout(()=>fail(new Error('Preview bind timed out')),15000);
    lines.on('line',line=> {
      const match=line.match(/^WeKan preview (http:\/\/127\.0\.0\.1:\d+)$/);
      if (match) {clearTimeout(timer);ok(match[1]);}
    });
    proc.finished.then(({code})=>{clearTimeout(timer);fail(new Error('Preview exited '+code));});
  });
  // First-run extraction has taken almost 150 seconds on Windows before
  // FerretDB even starts. Give each reported phase its own bounded deadline.
  let stage = 'install';
  let until = Date.now() + 360000;
  try {
    while (Date.now() < until) {
      const status = await (await fetch(origin+'/__wekan/status')).json();
      if (status.phase === 'failed') throw new Error(status.message);
      if (status.phase === 'ready') {
        assert.equal((await (await fetch(origin+'/sockjs/info')).json()).websocket,false);
        return {...proc,port:new URL(origin).port};
      }
      if (status.progress && status.progress !== stage) {
        stage = status.progress;
        until = Date.now() + (['database','board'].includes(stage) ? 150000 : 360000);
      }
      await delay(500);
    }
    throw new Error('WeKan startup timed out during ' + stage);
  } catch (error) {
    await stop(proc);
    throw error;
  }
}
async function stop(proc) {
  if (!proc) return;
  proc.child.stdin.end();
  let timer;
  try {
    const result=await Promise.race([proc.finished,new Promise((_,fail)=>{timer=setTimeout(()=>fail(new Error('Preview failed to close')),20000);})]);
    assert.equal(result.code,0);
  } finally { clearTimeout(timer); }
}
async function acceptance(app, round, mode, firstRound) {
  console.log('Browser preflight: '+round+' '+mode);
  const proc=startProcess(['scripts/acceptance.mjs'],{
    WEKAN_PREVIEW_PORT:app.port,WEKAN_ROUND:round,WEKAN_FIRST_ROUND:firstRound,
    WEKAN_TEST_MODE:mode,WEKAN_RESULTS:results
  },{stdio:'inherit'});
  const result=await proc.finished;
  assert.equal(result.code,0,'Browser preflight failed during '+round+' '+mode+' (signal: '+result.signal+')');
}
async function keyboard(app) {
  const proc = startProcess(['tests/keyboard-accessibility.mjs'], {
    WEKAN_PREVIEW_PORT: app.port, WEKAN_RESULTS: results
  }, {stdio:'inherit'});
  assert.equal((await proc.finished).code, 0, 'Keyboard and board action checks');
}
async function verifyOfflineFont(app) {
  const response = await fetch('http://127.0.0.1:' + app.port + '/__wekan/unifont-17.0.05.otf');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'font/otf');
  const hash = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
  assert.equal(hash, '85701ab9b1e251ee16f4df00b13f22eac311d72b7dab427a7d975fe7f5064702');
  console.log('The installed package served the original font with its verified SHA-256.');
}
async function verifyReport(round) {
  const report = JSON.parse(await readFile(join(results,'round-'+round+'.json'),'utf8'));
  for (const check of ['passwordLogin','liveCreate','liveDrag','reload','cardDetails','labelFilter','concurrentComments','afterRestart']) {
    assert.equal(report[check],true,round+' '+check);
  }
  assert.ok(report.boardTheme);
  assert.equal(report.boardThemeAfterRestart,report.boardTheme);
  return report;
}

const stamp = Date.now();
const firstRound = stamp+'r1', secondRound = stamp+'r2';
const data = join(directory,'data');
let app;
async function closeApp() {
  const active = app;
  app = undefined;
  await stop(active);
}
try {
  app = await start(data);
  await acceptance(app,firstRound,'create');
  await closeApp();

  app = await start(data);
  await acceptance(app,firstRound,'reopen');
  const first = await verifyReport(firstRound);
  assert.equal(first.registration,true);
  await acceptance(app,secondRound,'repeat',firstRound);
  await closeApp();

  app = await start(data);
  await acceptance(app,secondRound,'reopen',firstRound);
  const second = await verifyReport(secondRound);
  assert.equal(second.repeatRegistration,true);
  assert.equal(second.account,first.account);
  assert.equal(second.boardURL,first.boardURL);
  assert.notEqual(second.createdBoardURL,first.createdBoardURL);
  assert.equal(second.firstPassRetainedBeforeRepeat,true);
  assert.equal(second.firstPassRetainedAfterRestart,true);
  console.log('Both passes used the original account and board, with the saved cards and board theme read after clean shutdowns.');
  await closeApp();

  // Restore only user data into an empty directory. The package rebuilds its own cache.
  const restored = await mkdtemp(join(directory,'restored-'));
  for (const folder of ['sqlite','state','attachments']) {
    await cp(join(data,folder),join(restored,folder),{recursive:true});
  }
  app = await start(restored);
  let recoveredDatabase = false;
  if (process.platform === 'linux') {
    await recover(app);
    recoveredDatabase = true;
    console.log('Recovered from the private database stopping, using the restored app data.');
  }
  await acceptance(app,secondRound,'restore',firstRound);
  const restoredReport = await verifyReport(secondRound);
  assert.equal(restoredReport.coldBackupRestoredBothPasses,true);
  restoredReport.recoveredDatabase = recoveredDatabase;
  await writeFile(join(results,'round-'+secondRound+'.json'),JSON.stringify(restoredReport,null,2)+'\n');
  console.log('Cold backup restored both passes from only their account data, board state and attachment bytes.');
  await verifyOfflineFont(app);
  await keyboard(app);
} finally {
  try {
    await closeApp();
  } finally {
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
}
