import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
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
  const until=Date.now()+150000;
  while(Date.now()<until) {
    const status=await (await fetch(origin+'/__wekan/status')).json();
    if(status.phase==='failed') throw new Error(status.message);
    if(status.phase==='ready') {
      assert.equal((await (await fetch(origin+'/sockjs/info')).json()).websocket,false);
      return {...proc,port:new URL(origin).port};
    }
    await delay(500);
  }
  proc.child.stdin.end();
  throw new Error('WeKan startup timed out');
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
for(let index=1;index<=2;index++) {
  const data=join(directory,'round-'+index);
  const run=Date.now()+'r'+index;
  let app;
  try {
    app=await start(data);
    await acceptance(app,run,'create');
    await stop(app);
    app=undefined;
    app=await start(data);
    if (index===2 && process.platform==='linux') {
      await recover(app);
      console.log('Recovered from the private database stopping, using the same app data.');
    }
    await acceptance(app,run,'reopen');
    const report=JSON.parse(await readFile(join(results,'round-'+run+'.json'),'utf8'));
    assert.equal(report.liveDrag && report.cardDetails && report.labelFilter && report.afterRestart,true);
    console.log('Round '+index+' passed, including password login and file bytes after service restart.');
  } finally { await stop(app); }
}
