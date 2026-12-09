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
(() => {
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
async function installDocument(html) {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const page = document.importNode(parsed.documentElement, true);
  // Scripts parsed from a string are inert. Run fresh elements at their
  // original positions after installing the document structure.
  const scripts = [...page.querySelectorAll('script')].map(source => {
    const anchor = document.createComment('');
    source.parentNode.replaceChild(anchor, source);
    return { source, anchor };
  });
  const styles = [...page.querySelectorAll('link[rel=stylesheet]')].map(link => new Promise(resolve => {
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', resolve, { once: true });
  }));
  const root = document.documentElement;
  for (const attribute of [...root.attributes]) root.removeAttribute(attribute.name);
  for (const attribute of page.attributes) root.setAttribute(attribute.name, attribute.value);
  root.replaceChild(page.querySelector('head'), document.head);
  root.replaceChild(page.querySelector('body'), document.body);
  for (const { source, anchor } of scripts) {
    const script = document.createElement('script');
    for (const attribute of source.attributes) script.setAttribute(attribute.name, attribute.value);
    script.textContent = source.textContent;
    const type = script.getAttribute('type') || 'text/javascript';
    const external = type === 'module' || (script.hasAttribute('src') && ['text/javascript', 'application/javascript'].includes(type));
    const loaded = external && new Promise((resolve, reject) => {
      script.addEventListener('load', resolve, { once: true });
      script.addEventListener('error', () => reject(new Error('Could not load ' + script.src)), { once: true });
    });
    anchor.parentNode.replaceChild(script, anchor);
    if (loaded) await loaded;
  }
  document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
  await Promise.all(styles);
  window.dispatchEvent(new Event('load'));
}
function finishRestoredSignIn() {
  const deadline = Date.now() + 180000;
  function checkSession() {
    if (location.pathname !== '/sign-in' || location.search || location.hash) return;
    const meteor = window.Meteor;
    const router = window.Package?.['ostrio:flow-router-extra']?.FlowRouter;
    // A saved session may finish before the original login callback sees the sign-in route.
    if (router?.getRouteName() === 'atSignIn' && meteor?.status?.()?.connected &&
        !meteor.loggingIn() && meteor.userId()) {
      router.go('/');
    } else if (Date.now() < deadline) {
      setTimeout(checkSession, 500);
    }
  }
  checkSession();
}
async function openWeKan() {
  // A full navigation makes the desktop restart the private backend.
  // Let WeKan restore the session on its account route before entering the protected board list.
  if (checkpoint && location.pathname === '/' && !location.search && !location.hash) {
    history.replaceState(null, '', '/sign-in');
    bootstrappingSignIn = true;
  }
  const response = await fetch(location.href, {
    cache: 'no-store', redirect: 'error',
    headers: { Accept: 'text/html', 'X-WeKan-Open': '1' }
  });
  if (!response.ok || response.headers.get('X-WeKan-Document') !== '1') throw new Error('WeKan document unavailable');
  await installDocument(await response.text());
  if (bootstrappingSignIn) finishRestoredSignIn();
}
let retriedNativeCrash = false;
async function check() {
  try {
    const status = await (await fetch('/__wekan/status')).json();
    if (status.phase === 'ready') { await openWeKan(); return; }
    const failed = status.phase === 'failed';
    if (failed && checkpoint && !retriedNativeCrash &&
        ['WeKan exited (SIGSEGV)', 'WeKan exited (SIGABRT)'].includes(status.message)) {
      retriedNativeCrash = true;
      show(labels.reconnect, labels.offline);
      await fetch('/__wekan/retry', { method: 'POST', headers: { 'X-WeKan-Retry': '1' } });
      setTimeout(check, 800);
      return;
    }
    show(failed ? labels.failed + status.message : (labels[status.progress] || labels.install),
      !failed && status.progress === 'extract' ? labels.unpackTime : labels.offline);
    retry.hidden = !failed;
    if (failed) return;
  } catch (error) {
    if (document.getElementById('state') !== state) {
      console.error('WeKan document startup failed:', error);
      return;
    }
    show(labels.reconnect, '');
  }
  setTimeout(check, 800);
}
const checkpoint = document.querySelector('meta[name=wekan-checkpoint]');
let restored = !checkpoint;
let bootstrappingSignIn = false;
let companionRequest;
async function boot() {
  if (!restored) {
    try {
      show(zh ? '正在读取本机看板…' : 'Opening boards saved on this device…', '');
      const companion = await import('/wekan-companion.mjs');
      companionRequest ??= companion.receiveCompanionRequest();
      const request = await companionRequest;
      if (request?.companion) { await companion.showCompanion(request, checkpoint.content, installDocument); return; }
      if (typeof request?.path === 'string' && request.path.startsWith('/b/')) {
        const board = new URL(request.path, location.origin);
        if (board.origin === location.origin) history.replaceState(null, '', board.pathname + board.search);
      }
      const store = await import('/wekan-checkpoint.mjs');
      await store.attach(checkpoint.content, { closeCompanions: companion.closeCompanions });
      restored = true;
      checkpoint.remove();
    } catch (error) {
      console.error('WeKan could not finish native startup:', error);
      show(labels.failed + error.message, '');
      retry.hidden = false;
      return;
    }
  }
  await check();
}
retry.onclick = async () => {
  retry.hidden = true;
  if (!restored) { await boot(); return; }
  try { await fetch('/__wekan/retry',{method:'POST',headers:{'X-WeKan-Retry':'1'}}); }
  finally { check(); }
};
boot();
})();
</script></html>`;
