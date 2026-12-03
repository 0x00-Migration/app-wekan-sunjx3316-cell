export const startup = `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>WeKan</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #edf3f6; color: #193947; font: 16px/1.55 system-ui,sans-serif }
  main { width: min(92vw, 34rem); padding: 2.5rem; background: white; border-top: 5px solid #167497 }
  h1 { margin: 0 0 1rem; font-size: 2.2rem } p { margin: .6rem 0 } small { color: #546e7a }
  button { margin-top: 1rem; font: inherit; background: #17698b; color: white; border: 0; border-radius: 4px; padding: .5rem 1rem; cursor: pointer }
</style>
<main><h1>WeKan</h1><p id="state" role="status" aria-live="polite"></p><small id="explain"></small><br><button hidden id="retry"></button></main>
<script>
const zh = navigator.language.startsWith('zh');
document.documentElement.lang = zh ? 'zh' : 'en';
const labels = zh
  ? { install:'正在打开本地运行包…', database:'正在连接本地数据库…', board:'正在载入看板…', retry:'重试', failed:'启动失败。', first:'首次打开时会在本机解包。', offline:'看板与附件保存在此设备上。', reconnect:'正在重新连接…' }
  : { install:'Opening the local runtime…', database:'Connecting to the local database…', board:'Loading your boards…', retry:'Retry', failed:'Startup failed. ', first:'The first launch unpacks WeKan on this device.', offline:'Boards and attachments are stored on this device.', reconnect:'Reconnecting…' };
const state = document.getElementById('state');
const explain = document.getElementById('explain');
const retry = document.getElementById('retry');
retry.textContent = labels.retry;
async function check() {
  try {
    const status = await (await fetch('/__wekan/status')).json();
    if (status.phase === 'ready') { location.reload(); return; }
    const failed = status.phase === 'failed';
    state.textContent = failed ? labels.failed + status.message : (labels[status.progress] || labels.install);
    explain.textContent = !failed && status.progress === 'install' ? labels.first : labels.offline;
    retry.hidden = !failed;
    if (failed) return;
  } catch { state.textContent = labels.reconnect; }
  setTimeout(check, 800);
}
retry.onclick = async () => {
  retry.hidden = true;
  try { await fetch('/__wekan/retry',{method:'POST',headers:{'X-WeKan-Retry':'1'}}); }
  finally { check(); }
};
check();
</script></html>`;
