export const handoffParameter = '__wekan_open';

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
<main><h1>WeKan</h1><div role="status" aria-live="polite" aria-atomic="true"><p id="state"></p><small id="explain"></small></div><button hidden id="retry"></button></main>
<script>
const zh = navigator.language.startsWith('zh');
document.documentElement.lang = zh ? 'zh' : 'en';
const labels = zh
  ? { install:'正在检查本机已有的运行文件…', verify:'正在校验 WeKan 安装包…', extract:'正在解包 WeKan 运行文件…', database:'正在启动本地数据库…', board:'正在载入看板…', retry:'重试', failed:'启动失败。', unpackTime:'首次打开或修复时，解包可能需要几分钟。', offline:'看板与附件保存在此设备上。', reconnect:'正在重新连接…' }
  : { install:'Checking for an installed copy of WeKan…', verify:'Verifying the WeKan package…', extract:'Unpacking WeKan…', database:'Starting the local database…', board:'Loading your boards…', retry:'Retry', failed:'Startup failed. ', unpackTime:'Unpacking can take a few minutes on first launch or during a repair.', offline:'Boards and attachments are stored on this device.', reconnect:'Reconnecting…' };
const state = document.getElementById('state');
const explain = document.getElementById('explain');
const retry = document.getElementById('retry');
retry.textContent = labels.retry;
function show(message, detail) {
  if (state.textContent !== message) state.textContent = message;
  if (explain.textContent !== detail) explain.textContent = detail;
}
async function check() {
  try {
    const status = await (await fetch('/__wekan/status')).json();
    if (status.phase === 'ready') {
      const destination = new URL(location.href);
      destination.searchParams.set('${handoffParameter}', '1');
      location.assign(destination.href);
      return;
    }
    const failed = status.phase === 'failed';
    show(failed ? labels.failed + status.message : (labels[status.progress] || labels.install),
      !failed && status.progress === 'extract' ? labels.unpackTime : labels.offline);
    retry.hidden = !failed;
    if (failed) return;
  } catch { show(labels.reconnect, ''); }
  setTimeout(check, 800);
}
retry.onclick = async () => {
  retry.hidden = true;
  try { await fetch('/__wekan/retry',{method:'POST',headers:{'X-WeKan-Retry':'1'}}); }
  finally { check(); }
};
check();
</script></html>`;
