import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createCompanionRelay } from '../workers/companion-relay.mjs';

const base='http://acde.local', windowId='51', frame=32768;
function setup(t,limits) {
  const token=randomBytes(32).toString('hex');
  const relay=createCompanionRelay({windowId,token,limits});
  t.after(()=>relay.close());
  const control=(op,id,body,headers={})=>relay.control(new Request(base+'/__wekan/companion/'+op+(id?'?id='+id:''),{
    method:'POST',headers:{'acde-window':windowId,'x-wekan-companion':token,...headers},body
  }));
  const request=(path,opts={})=>relay.accept(new Request(new URL(path,base),{
    ...opts,headers:{'acde-window':windowId,...opts.headers}
  }));
  const next=async()=>{const r=await control('next');assert.equal(r.status,200);return r.json()};
  const head=(id,status=200,headers=[])=>control('headers',id,JSON.stringify({status,headers}));
  return {relay,control,request,next,head};
}
test('authenticated own-window HTTP preserves the original URL, status, attachment bytes and headers',async t=>{
  const f=setup(t);
  const bytes=randomBytes(2*frame+13);
  const pending=f.request('/api/boards?name=Demo',{method:'POST',body:bytes,
    headers:{'content-type':'application/octet-stream','x-wekan-companion':'private','connection':'x-drop','x-drop':'denied','cookie':'private'}});
  const task=await f.next();
  assert.equal(task.kind,'request');
  assert.equal(task.path,'/api/boards?name=Demo');
  assert.equal(task.method,'POST');assert.equal(task.hasBody,true);
  assert.deepEqual(task.headers,[['content-type','application/octet-stream']]);
  const received=[];
  for(;;){
    const r=await f.control('upload',task.id);
    if(r.status===204)break;
    assert.equal(r.status,200);
    const chunk=Buffer.from(await r.arrayBuffer());
    assert.ok(chunk.length>0 && chunk.length<=frame);received.push(chunk);
  }
  assert.deepEqual(Buffer.concat(received),bytes);
  assert.equal((await f.head(task.id,206,[['content-type','image/png'],['set-cookie','test=secret'],['connection','x-hop'],
    ['x-hop','invalid'],['content-range','bytes 3-9/25'],['x-acde-window','spoofed']])).status,204);
  const result=await pending;
  assert.equal(result.status,206);
  assert.deepEqual([...result.headers],[['content-range','bytes 3-9/25'],['content-type','image/png']]);
  const receivedBody=result.arrayBuffer();
  for(const part of received)assert.equal((await f.control('body',task.id,part)).status,204);
  assert.equal((await f.control('end',task.id)).status,204);
  assert.deepEqual(Buffer.from(await receivedBody),bytes);
  assert.equal((await f.control('end',task.id)).status,410);
});
test('SockJS xhr_streaming delivers its first event while the HTTP response remains open and honors backpressure',async t=>{
  const f=setup(t);
  const pending=f.request('/sockjs/100/abcdefgh/xhr_streaming',{method:'POST'});
  const task=await f.next();
  await f.head(task.id,200,[['content-type','application/javascript']]);
  const result=await pending;
  assert.equal((await f.control('body',task.id,'o\n')).status,204);
  let accepted=false;
  const heartbeat=f.control('body',task.id,'h\n').then(r=>{accepted=true;return r});
  await delay(15);assert.equal(accepted,false);
  const reader=result.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value),'o\n');
  assert.equal((await heartbeat).status,204);
  assert.equal(new TextDecoder().decode((await reader.read()).value),'h\n');
  await reader.cancel();
  assert.deepEqual(await f.next(),{kind:'cancel',id:task.id});
  assert.equal((await f.control('body',task.id,'more')).status,410);
});

test('the trusted HTML handoff preserves its document marker without accepting a client marker', async t => {
  const f = setup(t);
  const result = f.request('/b/board/example', { headers: { accept: 'text/html', 'X-WeKan-Document': '1' } });
  const job = await f.next();
  assert.deepEqual(job.headers, [['accept', 'text/html']]);
  assert.equal((await f.head(job.id, 200, [['content-type', 'text/html'], ['x-wekan-document', '1']])).status, 204);
  const document = await result;
  assert.equal(document.headers.get('X-WeKan-Document'), '1');
  const html = document.text();
  assert.equal((await f.control('body', job.id, '<html><title>WeKan</title></html>')).status, 204);
  await f.control('end', job.id);
  assert.match(await html, /<title>WeKan<\/title>/);
});
test('foreign windows, origins, control URLs and external redirects cannot use the companion',async t=>{
  const f=setup(t);
  for(const target of ['/__wekan/status','/version','/__acde/secret','/_desktop/settings','https://external.invalid/','//external.invalid/',
    '/%5c%5cexternal.invalid','/%5f%5fwekan/companion/next','/%252f__wekan'])assert.equal((await f.request(target)).status,403,target);
  assert.equal((await f.request('/',{headers:{'acde-window':'52'}})).status,403);
  assert.equal((await f.request('/',{method:'POST',headers:{origin:'https://foreign.invalid'}})).status,403);
  assert.equal((await f.control('next',null,null,{'x-wekan-companion':'wrong'})).status,403);
  assert.equal((await f.control('next',null,null,{'acde-window':'52'})).status,403);
  assert.equal((await f.control('next',null,null,{origin:'https://external.invalid'})).status,403);
  assert.equal(f.relay.control(new Request(base+'/wekan-tools.mjs')),null);
  const pending=f.request('/b/current');
  const task=await f.next();
  assert.equal((await f.head(task.id,302,[['location','https://external.invalid/']])).status,400);
  assert.equal((await pending).status,502);
});
test('bounds incoming, queued and outgoing work, cancels upload readers and releases idle long polls',async t=>{
  const f=setup(t,{concurrency:1,uploadBytes:8,responseBytes:8,idleMs:60,pollMs:100});
  const ac=new AbortController();let cancelled=false;
  const incoming=new ReadableStream({cancel(){cancelled=true}});
  const pending=f.request('/files',{signal:ac.signal,method:'POST',body:incoming,duplex:'half'});
  const task=await f.next();
  assert.equal((await f.request('/b/new')).status,429);
  const waiting=f.control('upload',task.id);
  ac.abort();
  assert.equal((await pending).status,499);
  assert.equal((await waiting).status,410);
  assert.equal(cancelled,true);
  assert.equal((await f.next()).kind,'cancel');
  assert.equal((await f.request('/files',{method:'POST',headers:{'content-length':'9'}})).status,413);
  const large=f.request('/files',{method:'POST',body:new Uint8Array(9)});
  const second=await f.next();
  assert.equal((await f.control('upload',second.id)).status,413);
  assert.equal((await large).status,413);
  assert.equal((await f.next()).kind,'cancel');
  const download=f.request('/cdn/storage/attachments/id/pic.png'),third=await f.next();
  await f.head(third.id);
  const body=(await download).arrayBuffer();
  assert.equal((await f.control('body',third.id,new Uint8Array(9))).status,413);
  await assert.rejects(body);
  assert.equal((await f.next()).kind,'cancel');
  const idle=f.request('/sockjs/42/client/xhr',{method:'POST'});
  await f.next();
  await delay(85);
  assert.equal((await idle).status,504);
  await f.next();
  const last=f.control('next');
  f.relay.close();
  assert.equal((await last).status,410);
});

test('an interrupted control upload releases the pending stream while ordinary escaped filenames remain available',async t=>{
  const token=randomBytes(32).toString('hex');
  const relay=createCompanionRelay({windowId,token});
  t.after(()=>relay.close());
  const ac=new AbortController();
  const creds={'acde-window':windowId,'x-wekan-companion':token};
  const pending=relay.accept(new Request(base+'/cdn/storage/id/99%25%20done%2Epng',{headers:creds,signal:ac.signal}));
  const meta=await (await relay.control(new Request(base+'/__wekan/companion/next',{method:'POST',headers:creds}))).json();
  assert.equal(meta.path,'/cdn/storage/id/99%25%20done%2Epng');
  let cancelled=false;
  const stream=new ReadableStream({cancel(){cancelled=true}});
  const blocked=relay.control(new Request(base+'/__wekan/companion/headers?id='+meta.id,{
    method:'POST',headers:creds,body:stream,duplex:'half'
  }));
  ac.abort();
  assert.equal((await pending).status,499);
  assert.equal((await blocked).status,410);
  assert.equal(cancelled,true);
  assert.equal(stream.locked,false);
});
