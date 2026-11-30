import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
const mode = env.WORKSYNC_STAGING_DATA_MODE || 'firestore';
if (!['firestore', 'maintenance', 'd1'].includes(mode)) throw new Error('WORKSYNC_STAGING_DATA_MODE không hợp lệ.');
const d1 = env.WORKSYNC_STAGING_D1_ID;
if (mode === 'd1' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(d1 ?? '')) {
  throw new Error('WORKSYNC_STAGING_D1_ID phải là ID database Cloudflare D1.');
}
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
    if (response && await test(response)) return;
    if (response?.body) await response.body.cancel().catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error('Kiểm tra sau triển khai thất bại: ' + label);
}

command(vite, ['build', '--mode', 'production'], fileURLToPath(new URL('../apps/web/', import.meta.url)));
command(pagesConfig, []);
const source = 'apps/api/wrangler.toml';
const vars = ['--var', 'WEB_ORIGIN:' + frontend.origin, '--var', 'API_ORIGIN:' + backend.origin,
  '--var', 'RP_ID:' + frontend.hostname, '--var', 'FIREBASE_PROJECT_ID:' + env.VITE_FIREBASE_PROJECT_ID,
  '--var', 'WORKSYNC_DATA_MODE:' + mode];
if (mode === 'd1') {
  const config = root + 'apps/api/.staging-config-' + randomUUID() + '.toml';
  const contents = readFileSync(root + source, 'utf8');
  writeFileSync(config, contents + '\n[[env.staging.d1_databases]]\nbinding = "WORKSYNC_D1"\n'
    + 'database_name = "worksync-staging-d1"\ndatabase_id = "' + d1 + '"\n', { flag: 'wx' });
  try {
    command(wrangler, ['deploy', '--config', config, '--env', 'staging', ...vars]);
  } finally {
    unlinkSync(config);
  }
} else {
  command(wrangler, ['deploy', '--config', source, '--env', 'staging', ...vars]);
}
await check(backend.origin + '/health', async response => response.ok
  && (await response.json().catch(() => null))?.database === mode, 'Worker /health và nguồn dữ liệu');
await check(backend.origin + '/v1/session', response => response.status === 401
  && response.headers.get('Access-Control-Allow-Origin') === frontend.origin, 'CORS và xác thực tại Cloudflare edge', {
  headers: { Origin: frontend.origin },
});
command(wrangler, ['pages', 'deploy', 'apps/web/dist/production', '--project-name', env.WORKSYNC_PAGES_PROJECT, '--branch', 'staging']);
await check(frontend.origin + '/', response => response.ok
  && Boolean(response.headers.get('Content-Security-Policy')?.includes(backend.origin)), 'Trang Pages và CSP');
console.log('WorkSync staging: ' + frontend.origin);
