import { randomUUID, timingSafeEqual } from 'node:crypto';

const prefix = '/__wekan/companion/';
const local = new Set(['http://localhost', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://acde.local']);
const methods = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']);
const frame = 32 * 1024;
const defaults = {
  concurrency: 64, uploadBytes: 32 * 1024 * 1024, responseBytes: 64 * 1024 * 1024,
  idleMs: 90000, lifetimeMs: 600000, pollMs: 12000
};
const noBodyStatus = new Set([204, 205, 304]);
const reply = (status, text) => new Response(text || null, {
  status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
});
const json = value => Response.json(value, { headers: { 'cache-control': 'no-store' } });

function allowedURL(url) {
  if (!local.has(url.origin) || url.username || url.password || url.hash) return false;
  // Prevent a second decoding layer in the browser or upstream from turning an
  // otherwise relative target into a native control URL or external authority.
  let path=url.pathname;
  for(let depth=0;depth<5;depth++){
    if(/%2f|%5c|^[\\/]{2}|\\|[\u0000-\u001f\u007f]/i.test(path) ||
       /(?:^|\/)\.{1,2}(?:\/|$)/.test(path) ||
       /^\/(?:__wekan|_*acde|_desktop|version)(?:\/|$)/i.test(path))return false;
    const decoded=path.replace(/%([0-9a-f]{2})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
    if(decoded===path)return true;
    path=decoded;
  }
  return false;
}

const dropped = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length', 'content-encoding',
  'cookie', 'set-cookie', 'set-cookie2', 'origin', 'referer', 'accept-encoding',
  'forwarded', 'refresh', 'clear-site-data', 'alt-svc'
]);
function copyHeaders(entries, target, outgoing) {
  const source = new Headers(entries);
  const hop = new Set((source.get('connection') || '').toLowerCase().split(',').map(v => v.trim()));
  const result = new Headers();
  for (let [name,value] of source) {
    if (outgoing && name === 'x-wekan-document' && value === '1' &&
        source.get('content-type')?.includes('text/html')) {
      result.set(name,value);
      continue;
    }
    if (dropped.has(name) || hop.has(name) || /^(acde-|x-acde-|x-wekan-|x-forwarded-|sec-|proxy-)/i.test(name)) continue;
    if (outgoing && name === 'location') {
      const redirect = new URL(value, target);
      if (redirect.origin !== target.origin || !allowedURL(redirect)) throw Error('Off-app redirect');
      value = redirect.pathname + redirect.search;
    }
    result.set(name,value);
  }
  return result;
}

// Read control bodies incrementally. Accepting an anonymous body via
// arrayBuffer() before checking its size would bypass the memory bound.
async function limitedBody(request, limit, signal) {
  if (Number(request.headers.get('content-length')) > limit) throw Error('Control frame exceeds its size limit');
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(), parts = [];
  const cancel=()=>{void reader.cancel().catch(()=>{})};
  if(signal.aborted)cancel();
  else signal.addEventListener('abort',cancel,{once:true});
  let size = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { void reader.cancel().catch(() => {}); throw Error('Control frame exceeds its size limit'); }
      parts.push(value);
    }
  } finally { signal.removeEventListener('abort',cancel);reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part,offset); offset += part.length; }
  return bytes;
}

export function createCompanionRelay({windowId,token,limits = {}}) {
  if (!/^\d+$/.test(String(windowId)) || typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token))
    throw Error('A native WeKan window and its approved companion token are required');
  const config = {...defaults,...limits};
  const expected = Buffer.from(token);
  const jobs = new Map(), queue = [];
  let polling, closed = false;
  function wake() { polling?.(); }
  function event(value) { queue.push(value); wake(); }
  function resetIdle(job) {
    clearTimeout(job.idle);
    job.idle = setTimeout(() => stop(job,504),config.idleMs);
    job.idle.unref?.();
  }
  function remove(job) {
    jobs.delete(job.id);
    job.controls.abort();
    clearTimeout(job.idle); clearTimeout(job.lifetime);
    job.request.signal.removeEventListener('abort',job.abort);
    if (job.reader) {
      const reader=job.reader;job.reader=undefined;
      void reader.cancel().catch(() => {}).finally(()=>{try { reader.releaseLock(); } catch {}});
    } else if (!job.uploadEnded && job.request.body && !job.request.body.locked) {
      void job.request.body.cancel().catch(()=>{});
    }
    job.remainder=undefined;
    job.unblock?.();
    // Bounded even if the companion frontend stops polling.
    const pos=queue.findIndex(e=>e.id===job.id);
    if(pos!==-1)queue.splice(pos,1);
  }
  function stop(job,status) {
    if (!jobs.has(job.id)) return;
    remove(job);
    if (job.delivered && !closed && queue.length < config.concurrency*2) event({kind:'cancel',id:job.id});
    if (job.controller) job.controller.error(Error('WeKan companion request interrupted'));
    else job.settle(reply(status,'WeKan companion request interrupted'));
  }
  function accept(request, url = new URL(request.url)) {
    if (closed) return Promise.resolve(reply(503));
    if (new URL(request.url).href!==url.href || !allowedURL(url) || !methods.has(request.method) ||
        request.headers.get('acde-window')!==String(windowId)) return Promise.resolve(reply(403));
    const origin=request.headers.get('origin');
    if (origin && !local.has(origin)) return Promise.resolve(reply(403));
    if (request.signal.aborted) return Promise.resolve(reply(499));
    if (jobs.size>=config.concurrency || queue.length>=config.concurrency*2) return Promise.resolve(reply(429));
    if (Number(request.headers.get('content-length'))>config.uploadBytes) return Promise.resolve(reply(413));
    const headers=[...copyHeaders(request.headers,url,false)];
    if (JSON.stringify(headers).length>24000 || url.href.length>12000) return Promise.resolve(reply(431));
    const job={
      id:randomUUID(), request, url, uploadEnded:!request.body, received:0, sent:0,
      controls:new AbortController(),
      abort:()=>stop(job,499)
    };
    const response=new Promise(resolve=>{job.settle=resolve});
    jobs.set(job.id,job);
    request.signal.addEventListener('abort',job.abort,{once:true});
    job.lifetime=setTimeout(()=>stop(job,504),config.lifetimeMs);
    job.lifetime.unref?.(); resetIdle(job);
    event({kind:'request',id:job.id,method:request.method,path:url.pathname+url.search,headers,hasBody:!!request.body});
    return response;
  }
  async function next(signal) {
    if (polling) return reply(409);
    if (!queue.length && !closed && !signal.aborted) {
      await new Promise(resolve=>{
        const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);polling=undefined;resolve()};
        const timer=setTimeout(done,config.pollMs);
        polling=done;
        signal.addEventListener('abort',done,{once:true});
      });
    }
    if(closed || signal.aborted)return reply(410);
    const e=queue.shift();
    if(!e)return reply(204);
    if(e.kind==='request'){const job=jobs.get(e.id); if(job){job.delivered=true;resetIdle(job)}}
    return json(e);
  }
  async function upload(job) {
    if (job.uploading) return reply(409);
    if (job.uploadEnded) return reply(204);
    job.uploading=true;
    try {
      job.reader ||= job.request.body.getReader();
      while (!job.remainder?.byteLength) {
        const {done,value}=await job.reader.read();
        if (!jobs.has(job.id)) return reply(410);
        if (done) {
          job.uploadEnded=true; job.reader.releaseLock(); job.reader=undefined;
          return reply(204);
        }
        job.received+=value.byteLength;
        if (job.received>config.uploadBytes) {stop(job,413);return reply(413)}
        job.remainder=value;
      }
      const chunk=job.remainder.subarray(0,frame);
      job.remainder=job.remainder.subarray(chunk.length);
      return new Response(chunk,{headers:{'cache-control':'no-store','content-type':'application/octet-stream'}});
    } finally {job.uploading=false}
  }
  async function dispatch(request,url,op) {
    const supplied=Buffer.from(request.headers.get('x-wekan-companion') || '');
    if (new URL(request.url).href!==url.href || !local.has(url.origin) || url.username || url.password || url.hash ||
        request.method!=='POST' || request.headers.get('acde-window')!==String(windowId) ||
        (request.headers.get('origin') && !local.has(request.headers.get('origin'))) ||
        supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return reply(403);
    if(closed)return reply(410);
    if(op==='next')return next(request.signal);
    const job=jobs.get(url.searchParams.get('id'));
    if(!job || !job.delivered)return reply(410);
    if(request.signal.aborted){stop(job,499);return reply(410)}
    const cancel=()=>stop(job,499);
    request.signal.addEventListener('abort',cancel,{once:true});
    resetIdle(job);
    try {
      if(op==='upload')return await upload(job);
      if(op==='fail'){stop(job,502);return reply(204)}
      if(job.writing)return reply(409);
      job.writing=true;
      try {
        if(op==='headers' && !job.started) {
          const data=await limitedBody(request,24000,job.controls.signal);
          if(!jobs.has(job.id))return reply(410);
          const meta=JSON.parse(new TextDecoder().decode(data));
          if(!Number.isInteger(meta.status) || meta.status<200 || meta.status>599 ||
              !Array.isArray(meta.headers) || meta.headers.length>150)throw Error('Invalid response headers');
          const headers=copyHeaders(meta.headers,job.url,true);
          const body=(job.request.method==='HEAD' || noBodyStatus.has(meta.status)) ? null : new ReadableStream({
            start(controller){job.controller=controller},
            pull(){job.unblock?.()},
            cancel(){stop(job,499)}
          });
          const result=new Response(body,{status:meta.status,headers});
          job.started=true;job.settle(result);
          return reply(204);
        }
        if(!job.started)return reply(409);
        if(op==='body' && job.controller) {
          const bytes=await limitedBody(request,frame,job.controls.signal);
          if (!jobs.has(job.id))return reply(410);
          job.sent+=bytes.length;
          if(job.sent>config.responseBytes){stop(job,502);return reply(413)}
          if(!bytes.length)return reply(204);
          // At most one accepted frame sits in the consumer's queue. A second
          // frame waits until the original HTTP consumer actually pulls.
          if(job.controller.desiredSize<=0)await new Promise(resolve=>{job.unblock=resolve});
          job.unblock=undefined;
          if(!jobs.has(job.id))return reply(410);
          job.controller.enqueue(bytes);return reply(204);
        }
        if(op==='end'){remove(job);job.controller?.close();return reply(204)}
        return reply(409);
      } finally {job.writing=false}
    } catch {stop(job,502);return reply(400)}
    finally {request.signal.removeEventListener('abort',cancel)}
  }
  return {
    accept,
    control(request,url=new URL(request.url)) {
      if(!url.pathname.startsWith(prefix))return null;
      return dispatch(request,url,url.pathname.slice(prefix.length));
    },
    close() {
      closed=true;wake();
      for(const job of [...jobs.values()])stop(job,503);
      queue.length=0;
    }
  };
}
