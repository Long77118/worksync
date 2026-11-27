import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { httpsOrigin } from './configure-pages.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const modules = new URL('../node_modules/', import.meta.url);
const wrangler = fileURLToPath(new URL('wrangler/bin/wrangler.js', modules));
const vite = fileURLToPath(new URL('vite/bin/vite.js', modules));
const pagesConfig = fileURLToPath(new URL('./configure-pages.mjs', import.meta.url));
const required = [
  'CLOUDFLARE_ACCOUNT_ID', 'WORKSYNC_PAGES_PROJECT', 'WORKSYNC_WEB_ORIGIN',
  'VITE_API_ORIGIN', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_APP_ID',
];
const missing = required.filter(name => !process.env[name]);
if (missing.length) throw new Error('Thiếu biến staging: ' + missing.join(', '));
const env = process.env;
const frontend = httpsOrigin(env.WORKSYNC_WEB_ORIGIN, 'WORKSYNC_WEB_ORIGIN');
const backend = httpsOrigin(env.VITE_API_ORIGIN, 'VITE_API_ORIGIN');
if (!/^worksync-api-staging\.[a-z\d-]+\.workers\.dev$/.test(backend.hostname)) {
  throw new Error('VITE_API_ORIGIN phải là URL workers.dev của Worker worksync-api-staging.');
}
if (!/^[a-z\d-]+$/.test(env.WORKSYNC_PAGES_PROJECT) || !/^[a-z][a-z\d-]{4,28}[a-z\d]$/.test(env.VITE_FIREBASE_PROJECT_ID)) {
  throw new Error('Tên Cloudflare Pages hoặc Firebase Project ID không hợp lệ.');
}
function command(script, args, cwd = root) {
  const child = spawnSync(process.execPath, [script, ...args], { cwd, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error('Lệnh triển khai hoặc build thất bại.');
}
async function check(url, test, label, options) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const response = await fetch(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (response && test(response)) return;
    if (response?.body) await response.body.cancel().catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error('Kiểm tra sau triển khai thất bại: ' + label);
}

command(vite, ['build', '--mode', 'production'], fileURLToPath(new URL('../apps/web/', import.meta.url)));
command(pagesConfig, []);
command(wrangler, ['deploy', '--config', 'apps/api/wrangler.toml', '--env', 'staging',
  '--var', 'WEB_ORIGIN:' + frontend.origin, '--var', 'API_ORIGIN:' + backend.origin,
  '--var', 'RP_ID:' + frontend.hostname, '--var', 'FIREBASE_PROJECT_ID:' + env.VITE_FIREBASE_PROJECT_ID]);
await check(backend.origin + '/health', response => response.status === 200, 'Worker /health');
await check(backend.origin + '/v1/session', response => response.status === 401
  && response.headers.get('Access-Control-Allow-Origin') === frontend.origin, 'CORS và xác thực tại Cloudflare edge', {
  headers: { Origin: frontend.origin },
});
command(wrangler, ['pages', 'deploy', 'apps/web/dist/production', '--project-name', env.WORKSYNC_PAGES_PROJECT, '--branch', 'staging']);
await check(frontend.origin + '/', response => response.ok
  && Boolean(response.headers.get('Content-Security-Policy')?.includes(backend.origin)), 'Trang Pages và CSP');
console.log('WorkSync staging: ' + frontend.origin);
