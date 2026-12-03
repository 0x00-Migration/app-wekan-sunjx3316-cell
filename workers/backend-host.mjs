export async function backendHost(entry) {
  const nativeModule = 'acde:backend';
  try {
    return await import(nativeModule);
  } catch (error) {
    // acdev 1.x runs the fetch backend as a regular Bun or Node process.
    // Only fall back in the application environment supplied by that host.
    const dataDir = globalThis.process?.env?.ACDE_APP_DATA;
    if (!dataDir) throw error;
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const packageRoot = fileURLToPath(new URL('../', entry));
    return {
      legacy: true,
      info: { os: process.platform, dataDir, packageRoot },
      spawnWorker(program, args, events) {
        const child = spawn(fileURLToPath(program), args, { cwd: dataDir, windowsHide: true, stdio: 'pipe' });
        child.stdout.on('data', events.stdout);
        child.stderr.on('data', events.stderr || (() => {}));
        child.on('error', error => events.error?.(error));
        child.stdin.on('error', error => events.error?.(error));
        return {
          exited: new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal }))),
          write(bytes) { return new Promise((resolve, reject) => child.stdin.write(bytes, error => error ? reject(error) : resolve())); },
          closeStdin() { return new Promise(resolve => child.stdin.end(resolve)); },
          terminate() { child.kill(); }
        };
      },
      onShutdown(shutdown) {
        const stop = () => { void shutdown().finally(() => process.exit(0)); };
        process.once('SIGTERM', stop);
        process.once('SIGINT', stop);
      }
    };
  }
}
