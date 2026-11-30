import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GoogleAuth } from 'google-auth-library';

const scope = 'https://www.googleapis.com/auth/datastore';
const database = '(default)';
const version = 1;

export function decodeDocumentValue(value) {
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('integerValue' in value && Number.isSafeInteger(Number(value.integerValue))) return Number(value.integerValue);
  if ('doubleValue' in value && Number.isFinite(value.doubleValue)) return value.doubleValue;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeDocumentValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  throw new Error('Bản ghi chứa kiểu dữ liệu WorkSync không hỗ trợ.');
}
const decodeFields = (fields = {}) => Object.fromEntries(
  Object.entries(fields).map(([key, value]) => [key, decodeDocumentValue(value)])
);
const quote = s => "'" + s.replaceAll("'", "''") + "'";
function canonical(input) {
  if (Array.isArray(input)) return input.map(canonical);
  if (!input || typeof input !== 'object') return input;
  return Object.fromEntries(Object.keys(input).sort().map(key => [key, canonical(input[key])]));
}

export function manifest(documents) {
  const digest = createHash('sha256');
  const counts = new Map();
  const keys = new Set();
  const ordered = [...documents].sort((a, b) =>
    Buffer.compare(Buffer.from(a.collection + '/' + a.id), Buffer.from(b.collection + '/' + b.id)));
  for (const { collection, id, body } of ordered) {
    if (typeof collection !== 'string' || typeof id !== 'string' || !collection || !id
      || /[\/\u0000]/.test(collection) || /[\/\u0000]/.test(id) || !body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Bản sao chứa đường dẫn hoặc nội dung không hợp lệ.');
    }
    const key = collection + '/' + id;
    if (keys.has(key)) throw new Error('Bản sao chứa ID trùng lặp.');
    keys.add(key);
    counts.set(collection, (counts.get(collection) ?? 0) + 1);
    digest.update(JSON.stringify([collection, id, canonical(body)]) + '\n');
  }
  return { count: ordered.length, collections: Object.fromEntries(counts), digest: digest.digest('hex') };
}

function validate(snapshot) {
  if (snapshot.version !== version || snapshot.database !== database || !Array.isArray(snapshot.documents)) {
    throw new Error('Định dạng bản sao WorkSync không hợp lệ.');
  }
  const actual = manifest(snapshot.documents);
  if (snapshot.digest !== actual.digest) throw new Error('Mã kiểm tra bản sao không khớp.');
  if (!snapshot.documents.some(row => row.collection === 'users' && row.body.id === row.id
      && row.body.role === 'admin' && row.body.enabled === true && !row.body.provisioning
      && !row.body.deletedAt && !row.body.deletionRequestedAt)) {
    throw new Error('Bản sao thiếu tài khoản quản trị đang hoạt động.');
  }
  return actual;
}

export function importSql(snapshot) {
  validate(snapshot);
  const start = 'UPDATE worksync_state SET revision = CASE WHEN revision = 0 AND imported_digest IS NULL'
    + ' AND NOT EXISTS (SELECT 1 FROM worksync_documents) THEN 0 ELSE -1 END WHERE id = 1;';
  return [start, ...snapshot.documents.map(({ collection, id, body }) =>
    'INSERT INTO worksync_documents (collection, id, body) VALUES ('
    + [collection, id, JSON.stringify(body)].map(quote).join(', ') + ');')].join('\n') + '\n';
}

async function firestore(project) {
  const auth = new GoogleAuth({ projectId: project, scopes: [scope] });
  const supplied = process.env.WORKSYNC_GOOGLE_ACCESS_TOKEN;
  const token = supplied || await auth.getAccessToken();
  if (!token) throw new Error('Cần Google Application Default Credentials để đọc Firestore.');
  const root = 'projects/' + project + '/databases/' + database + '/documents';
  const readTime = new Date(Date.now() - 1000).toISOString();
  async function request(url, payload) {
    const response = await fetch('https://firestore.googleapis.com/v1/' + root + url, {
      method: payload ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data) return data;
    const code = data?.error?.status;
    throw new Error('Firestore HTTP ' + response.status + (/^[A-Z_]+$/.test(code ?? '') ? ' ' + code : ''));
  }
  const collections = [];
  let pageToken;
  do {
    const page = await request(':listCollectionIds', { readTime, pageSize: 100, pageToken });
    collections.push(...(page.collectionIds ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);

  const documents = [];
  for (const collection of collections) {
    do {
      const params = new URLSearchParams({ readTime, pageSize: '100', orderBy: '__name__' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await request('/' + encodeURIComponent(collection) + '?' + params);
      for (const doc of page.documents ?? []) {
        const prefix = root + '/' + collection + '/';
        if (!doc.name.startsWith(prefix)) throw new Error('Firestore trả về đường dẫn ngoài collection đang xuất.');
        documents.push({ collection, id: doc.name.slice(prefix.length), body: decodeFields(doc.fields) });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
  }
  return { version, project, database, readTime, digest: manifest(documents).digest, documents };
}

function queryD1(id, sql) {
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', id, '--remote', '--json', '--command', sql], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error('Không đọc được D1 qua Wrangler. Kiểm tra quyền D1 và ID database.');
  const [response] = JSON.parse(result.stdout);
  if (!response?.success || !Array.isArray(response.results)) throw new Error('D1 trả kết quả không hợp lệ.');
  return response.results;
}

function compareD1(id, snapshot) {
  const expected = validate(snapshot);
  const documents = [];
  let cursor;
  while (true) {
    const condition = cursor ? ' WHERE (collection, id) > (' + quote(cursor.collection) + ', ' + quote(cursor.id) + ')' : '';
    const rows = queryD1(id, 'SELECT collection, id, body FROM worksync_documents'
      + condition + ' ORDER BY collection, id LIMIT 100');
    documents.push(...rows.map(row => ({ ...row, body: JSON.parse(row.body) })));
    if (rows.length < 100) break;
    cursor = rows.at(-1);
  }
  const actual = manifest(documents);
  if (actual.count !== expected.count || actual.digest !== expected.digest) {
    throw new Error('Nội dung hoặc số lượng bản ghi D1 khác bản sao Firestore.');
  }
  return actual;
}

async function main([command, source, target, mode, ...extra]) {
  if (!source || !target || extra.length) throw new Error('Dùng export PROJECT SNAPSHOT, prepare SNAPSHOT SQL hoặc verify SNAPSHOT D1_ID [--activate].');
  if (command === 'export' && !mode && /^[a-z][a-z\d-]{4,28}[a-z\d]$/.test(source)) {
    const snapshot = await firestore(source);
    const report = validate(snapshot);
    await writeFile(target, JSON.stringify(snapshot) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ readTime: snapshot.readTime, ...report }));
    return;
  }
  const snapshot = JSON.parse(await readFile(source, 'utf8'));
  if (command === 'prepare' && !mode) {
    await writeFile(target, importSql(snapshot), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(validate(snapshot)));
    return;
  }
  if (command !== 'verify' || (mode && mode !== '--activate')
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(target)) throw new Error('Chọn thao tác và ID D1 hợp lệ.');
  const report = compareD1(target, snapshot);
  if (mode) {
    const rows = queryD1(target, 'UPDATE worksync_state SET imported_digest = ' + quote(report.digest)
      + ' WHERE id = 1 AND revision = 0 AND (imported_digest IS NULL OR imported_digest = ' + quote(report.digest)
      + ') RETURNING imported_digest');
    if (rows[0]?.imported_digest !== report.digest) throw new Error('D1 không ở trạng thái sẵn sàng để chuyển.');
  }
  console.log(JSON.stringify(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error.code ?? error.message); process.exitCode = 1; }
}
