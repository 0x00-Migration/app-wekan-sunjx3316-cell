import fs from 'acde:fs';
import self from 'acde:window';

const path = 'wekan-checkpoint-v1.bin';
const block = 128 * 1024;
const maxManifest = 4 * 1024 * 1024;
const magic = [87,75,67,80,1];
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

export async function attach(token, { closeCompanions = () => {} } = {}) {
  const zh = navigator.language.startsWith('zh');
  const keyPath = 'wekan-window-' + self.id + '.key';
  if (token) await fs.writeFile('private',keyPath,token);
  else token = (await fs.readText('private',keyPath)).text;
  async function call(action, body) {
    const reply = await fetch('/__wekan/checkpoint/' + action,{
      method:'POST',headers:{'X-WeKan-Checkpoint':token},body,cache:'no-store',
    });
    if (!reply.ok) throw new Error((await reply.text()) || 'Checkpoint request failed (' + reply.status + ')');
    return reply;
  }
  async function restore() {
    let header;
    try { header = await fs.readRange('private',path,0,9); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await call('restored','null');
      return;
    }
    const first = Uint8Array.from(header.data);
    if (first.length !== 9 || magic.some((byte,i) => first[i] !== byte)) throw new Error('Invalid WeKan checkpoint');
    const length = new DataView(first.buffer).getUint32(5);
    if (length > maxManifest || length + 9 > header.size) throw new Error('Invalid WeKan checkpoint length');
    const read = async (offset,size) => {
      const part = await fs.readRange('private',path,offset,size,{ifVersion:header.version});
      const bytes = Uint8Array.from(part.data);
      if (bytes.length !== size) throw new Error('Incomplete WeKan checkpoint');
      return bytes;
    };
    const json = new TextDecoder().decode(await read(9,length));
    const files = JSON.parse(json);
    await call('begin',json);
    let cursor = 9 + length;
    for (const [i,file] of files.entries()) {
      let offset = 0;
      do {
        const count = Math.min(block,file.size-offset);
        const bytes = count ? await read(cursor,count) : new Uint8Array();
        await call('write?index='+i+'&offset='+offset,bytes);
        cursor += count;
        offset += count;
      } while (offset < file.size);
    }
    if (cursor !== header.size) throw new Error('Unexpected bytes in WeKan checkpoint');
    await call('restored',JSON.stringify(header.version));
  }
  async function save(files,destination,options) {
    const json = new TextEncoder().encode(JSON.stringify(files));
    const header = new Uint8Array(9 + json.length);
    header.set(magic); new DataView(header.buffer).setUint32(5,json.length); header.set(json,9);
    const {id} = await fs.openWrite('private',destination,options);
    let cursor = 0;
    try {
      await fs.writeChunk(id,0,header);
      cursor += header.length;
      for (const [i,file] of files.entries()) {
        for (let offset=0;offset<file.size;) {
          const reply = await call('read?index='+i+'&offset='+offset);
          const chunk = new Uint8Array(await reply.arrayBuffer());
          if (!chunk.length || chunk.length > Math.min(block,file.size-offset)) throw new Error('Invalid WeKan checkpoint data');
          await fs.writeChunk(id,cursor,chunk);
          cursor += chunk.length; offset += chunk.length;
        }
      }
      await fs.truncateWrite(id,cursor);
      return (await fs.commitWrite(id)).version;
    } catch (error) {
      await fs.abortWrite(id).catch(() => {});
      throw error;
    }
  }
  let allowClose = false, closing = false;
  function notice(text) {
    let node = document.getElementById('wekan-save-status');
    if (!node) {
      node = document.createElement('div');
      node.id = 'wekan-save-status'; node.setAttribute('role','status');
      node.style.cssText = 'position:fixed;bottom:1rem;left:1rem;right:1rem;z-index:2147483647;padding:1rem;background:#193947;color:white';
      document.body.append(node);
    }
    node.textContent = text;
  }
  async function finish() {
    try {
      await closeCompanions();
      const connection = globalThis.Meteor?.connection;
      const deadline = Date.now() + 10000;
      while (connection?._anyMethodsAreOutstanding?.()) {
        if (Date.now() > deadline) throw new Error(zh ? '看板仍在等待服务器确认。' : 'Board changes are still awaiting confirmation.');
        await sleep(100);
      }
      let result = await (await call('close')).json();
      while (result.action === 'wait') {
        await sleep(200);
        result = await (await call('close')).json();
      }
      if (result.action === 'save') {
        notice(zh ? '正在保存本机看板和附件…' : 'Saving boards and attachments on this device…');
        const options = result.baseVersion === null ? {create:'new'} : {create:'never',ifVersion:result.baseVersion};
        try {
          const version = await save(result.files,path,options);
          await call('saved',JSON.stringify(version));
        } catch (error) {
          if (!['EEXIST','ECONFLICT','ENOENT'].includes(error.code)) throw error;
          // Another independent app host has published since this workspace
          // started. Keep both real databases intact, including attachment bytes.
          const alternate = result.recovery;
          await save(result.files,alternate,{create:'new'});
          await call('preserved');
          await fs.delete('private',keyPath).catch(() => {});
          notice((zh ? '另一窗口已保存。请记下此副本的文件名，再关闭窗口。独立副本：' : 'Another window saved first. Note this file name, then close the window. This workspace was saved separately as ') + alternate);
          allowClose = true;
          return;
        }
      } else if (result.action !== 'close') throw new Error('Unexpected close response');
      allowClose = true;
      await fs.delete('private',keyPath).catch(() => {});
      if (await self.close() === false) {
        allowClose = false;
        await fs.writeFile('private',keyPath,token);
        await call('rejoin');
      }
    } catch (error) {
      await call('cancel-save').catch(() => {});
      notice((zh ? '保存未完成。再次关闭窗口可重试。' : 'Save did not finish. Close this window again to retry. ') + error.message);
    } finally { closing = false; }
  }
  const unbind = self.on('beforeclose',() => {
    if (allowClose) return true;
    if (!closing) { closing = true; void finish(); }
    return false;
  });
  try {
    for (;;) {
      const result = await (await call('join')).json();
      if (result.action === 'ready') return;
      if (result.action === 'restore') {
        try { await restore(); return; }
        catch (error) { await call('cancel-restore').catch(() => {}); throw error; }
      }
      await sleep(300);
    }
  } catch (error) {
    unbind();
    throw error;
  }
}
