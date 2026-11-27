import { GoogleAuth } from 'google-auth-library';

function field(value) {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number' && Number.isSafeInteger(value)) return { integerValue: String(value) };
  if (value === null) return { nullValue: null };
  throw new Error('Unsupported seed value');
}

export async function firebaseTools(projectId) {
  if (!/^[a-z][a-z\d-]{4,61}[a-z\d]$/.test(projectId)) throw new Error('ID dự án không hợp lệ.');
  const auth = new GoogleAuth({ projectId, scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  const token = await auth.getAccessToken();
  if (!token) throw new Error('Application Default Credentials chưa sẵn sàng.');
  const docRoot = 'projects/' + projectId + '/databases/(default)/documents';
  const firestore = 'https://firestore.googleapis.com/v1/' + docRoot;
  const identity = 'https://identitytoolkit.googleapis.com/v1/projects/' + projectId + '/accounts';

  async function post(url, body) {
    const response = await fetch(url, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json().catch(() => null);
    if (response.ok) return data;
    const code = [data?.error?.message, data?.error?.status].find(value => typeof value === 'string' && /^[A-Z0-9_]+$/.test(value));
    throw Object.assign(new Error('Google API HTTP ' + response.status), { code });
  }
  return {
    lookup: async email => (await post(identity + ':lookup', { email: [email] })).users?.[0] ?? null,
    create: data => post(identity, data),
    get: async path => {
      const [doc] = await post(firestore + ':batchGet', { documents: [docRoot + '/' + path] });
      return doc?.found?.fields ?? null;
    },
    commit: entries => post(firestore + ':commit', { writes: entries.map(([path, data, onlyNew]) => ({
      update: { name: docRoot + '/' + path, fields: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, field(value)])) },
      currentDocument: onlyNew ? { exists: false } : undefined,
    })) }),
  };
}
