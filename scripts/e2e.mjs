import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const port = Number(process.env.WS_E2E_PORT || 5181);
const root = fileURLToPath(new URL('../apps/web/', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/@playwright/test/cli.js', import.meta.url));
const config = { root, mode: 'demo', configLoader: 'runner', clearScreen: false };
await build(config);
const server = await preview({ ...config, preview: { host: '127.0.0.1', port, strictPort: true } });
if (process.argv[2] === '--serve-only') {
  server.printUrls();
} else {
  try {
    const child = spawn(process.execPath, [cli, 'test', ...process.argv.slice(2)], {
      env: { ...process.env, WS_E2E_OWN_SERVER: '1' },
      stdio: 'inherit',
    });
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => resolve(code ?? 1));
    });
  } finally {
    server.httpServer.closeAllConnections();
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
}
