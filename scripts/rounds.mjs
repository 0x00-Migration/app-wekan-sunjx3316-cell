import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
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
async function acceptance(app, round, mode) {
  const proc=startProcess(['scripts/acceptance.mjs'],{WEKAN_PREVIEW_PORT:app.port,WEKAN_ROUND:round,WEKAN_TEST_MODE:mode,WEKAN_RESULTS:results},{stdio:'inherit'});
  const result=await proc.finished;
  if(result.code!==0)throw new Error('Browser acceptance failed ('+mode+')');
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
for(let index=1;index<=2;index++) {
  const data=join(directory,'round-'+index);
  const run=Date.now()+'r'+index;
  let app;
  try {
    app=await start(data);
    await acceptance(app,run,'create');
    await stop(app);
    app=undefined;
    let reopenDirectory = data;
    if (index === 2) {
      // Copy only the three user-data directories after a clean shutdown.
      // The installed package reconstructs its runtime cache at the new location.
      reopenDirectory = await mkdtemp(join(directory,'restored-'));
      for (const folder of ['sqlite','state','attachments'])
        await cp(join(data,folder),join(reopenDirectory,folder),{recursive:true});
    }
    app=await start(reopenDirectory);
    let recoveredDatabase = false;
    if (index===2 && process.platform==='linux') {
      await recover(app);
      recoveredDatabase = true;
      console.log('Recovered from the private database stopping, using the same app data.');
    }
    await acceptance(app,run,'reopen');
    const reportPath = join(results,'round-'+run+'.json');
    const report = JSON.parse(await readFile(reportPath,'utf8'));
    assert.equal(report.liveDrag && report.cardDetails && report.labelFilter && report.afterRestart && report.passwordLogin,true);
    assert.ok(report.boardTheme);
    assert.equal(report.boardThemeAfterRestart, report.boardTheme);
    report.reopenMode = index === 2 ? 'cold-backup-in-new-directory' : 'original-directory';
    report.recoveredDatabase = recoveredDatabase;
    await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
    if (index === 2) console.log('Cold backup restored in a new directory, with the original account, board theme and attachment bytes.');
    console.log('Round '+index+' passed, including password login, board theme and file bytes after service restart.');
    if (index === 2) {
      await verifyOfflineFont(app);
      await keyboard(app);
    }
  } finally { await stop(app); }
}
