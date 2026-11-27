import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

export function httpsOrigin(value, name) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || value !== url.origin || !/^[a-z\d.-]+$/.test(url.hostname) || url.port) {
    throw new Error(name + ' cần là origin HTTPS, ví dụ https://api.example.com.');
  }
  return url;
}

const web = new URL('../apps/web/', import.meta.url);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const api = loadEnv('production', fileURLToPath(web), 'VITE_').VITE_API_ORIGIN;
  const headersPath = new URL('dist/production/_headers', web);
  if (api) {
    const { origin } = httpsOrigin(api, 'VITE_API_ORIGIN');
    const headers = await readFile(headersPath, 'utf8');
    if (!headers.includes('https://api.worksync.example.com')) throw new Error('Thiếu origin mẫu trong cấu hình CSP.');
    await writeFile(headersPath, headers.replace('https://api.worksync.example.com', origin));
  }
}
