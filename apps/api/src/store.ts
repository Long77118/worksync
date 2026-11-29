import { googleAccess } from './crypto';
import { AppError, conflict } from './http';
import type { Env } from './models';

type Value =
  | { nullValue: null } | { booleanValue: boolean } | { stringValue: string }
  | { integerValue: string } | { doubleValue: number } | { timestampValue: string }
  | { arrayValue: { values?: Value[] } } | { mapValue: { fields?: Record<string, Value> } };
interface Document { name: string; fields?: Record<string, Value>; updateTime: string }
export interface Filter { field: string; op: 'EQUAL' | 'LESS_THAN' | 'LESS_THAN_OR_EQUAL' | 'GREATER_THAN_OR_EQUAL'; value: unknown }
export interface Query {
  filters?: Filter[]; order?: { field: string; descending?: boolean }; limit?: number;
  documentIdRange?: { from: string; to: string };
}
interface Write { update?: { name: string; fields: Record<string, Value> }; delete?: string; currentDocument?: { exists?: boolean } }

function encode(value: unknown): Value {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number' && Number.isFinite(value)) return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (typeof value === 'object') return { mapValue: { fields: fields(value) } };
  throw new Error('Unsupported stored value');
}
const fields = (value: object) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, encode(v)]));
function decode(value: Value): unknown {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decode);
  return unpack(value.mapValue.fields);
}
const unpack = (input: Document['fields']) => Object.fromEntries(Object.entries(input ?? {}).map(([k, v]) => [k, decode(v)]));
export interface Reader {
  get<T>(path: string): Promise<T | null>;
  getMany<T>(paths: string[]): Promise<(T | null)[]>;
  query<T>(collection: string, options?: Query): Promise<T[]>;
}
export interface Transaction extends Reader {
  set(path: string, value: object, create?: boolean): void;
  delete(path: string): void;
}
export interface Database extends Reader {
  transaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T>;
}
class Retryable extends Error {}
export const eq = (field: string, value: unknown): Filter => ({ field, value, op: 'EQUAL' });
export const lt = (field: string, value: unknown): Filter => ({ field, value, op: 'LESS_THAN' });
export const between = (field: string, from: unknown, to: unknown): Filter[] => [
  { field, value: from, op: 'GREATER_THAN_OR_EQUAL' }, { field, value: to, op: 'LESS_THAN_OR_EQUAL' },
];
export class Firestore implements Database {
  private readonly root: string;
  constructor(private readonly env: Env) {
    this.root = 'projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
  }
  private async request<T>(route: string, data: object): Promise<T> {
    const token = await googleAccess(this.env);
    const result = await fetch('https://firestore.googleapis.com/v1/' + this.root + route, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!result.ok) {
      type ErrorPayload = { error?: { status?: string } };
      const payload = await result.json().catch(() => ({})) as ErrorPayload | ErrorPayload[];
      const upstreamStatus = (Array.isArray(payload) ? payload[0] : payload)?.error?.status ?? '';
      if (['ABORTED', 'ALREADY_EXISTS'].includes(upstreamStatus)) throw new Retryable();
      const code = this.env.APP_ENV === 'staging'
        ? ['DATABASE', route.slice(1).toUpperCase(), result.status, /^[A-Z_]+$/.test(upstreamStatus) ? upstreamStatus : null].filter(Boolean).join('_')
        : 'DATABASE';
      throw new AppError(503, code, 'Không thể truy cập dữ liệu lúc này.');
    }
    return result.json() as Promise<T>;
  }
  private reader(transaction?: string): Reader {
    const getMany = async <T>(paths: string[]) => {
      if (!paths.length) return [];
      const documents = paths.map(path => this.root + '/' + path);
      const rows = await this.request<{ found?: Document }[]>(':batchGet', { documents, transaction });
      const found = new Map(rows.flatMap(row => row.found ? [[row.found.name, unpack(row.found.fields) as T] as const] : []));
      return documents.map(name => found.get(name) ?? null);
    };
    return {
      get: async <T>(path: string) => (await getMany<T>([path]))[0],
      getMany,
      query: async <T>(collection: string, options: Query = {}) => {
        const range = options.documentIdRange;
        const filters = (options.filters ?? []).map(filter => ({
          fieldFilter: { field: { fieldPath: filter.field }, op: filter.op, value: encode(filter.value) },
        }));
        const documentFilters = range ? between('__name__', range.from, range.to).map(filter => ({
          fieldFilter: { field: { fieldPath: filter.field }, op: filter.op,
            value: { referenceValue: this.root + '/' + collection + '/' + filter.value } },
        })) : [];
        const where = [...filters, ...documentFilters];
        const order = options.order ?? (range ? { field: '__name__' } : undefined);
        const rows = await this.request<{ document?: Document }[]>(':runQuery', {
          transaction, structuredQuery: {
            from: [{ collectionId: collection }],
            where: where.length ? { compositeFilter: { op: 'AND', filters: where } } : undefined,
            orderBy: order ? [{ field: { fieldPath: order.field }, direction: order.descending ? 'DESCENDING' : 'ASCENDING' }] : undefined,
            limit: options.limit,
          },
        });
        return rows.flatMap(({ document }) => {
          if (!document) return [];
          const data = unpack(document.fields);
          return [((range ? { ...data, id: document.name.split('/').at(-1) } : data) as T)];
        });
      },
    };
  }
  get<T>(path: string) { return this.reader().get<T>(path); }
  getMany<T>(paths: string[]) { return this.reader().getMany<T>(paths); }
  query<T>(collection: string, options?: Query) { return this.reader().query<T>(collection, options); }
  async transaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { transaction } = await this.request<{ transaction: string }>(':beginTransaction', { options: { readWrite: {} } });
      const writes: Write[] = [];
      try {
        const result = await operation({
          ...this.reader(transaction),
          set: (path, value, create) => writes.push({
            update: { name: this.root + '/' + path, fields: fields(value) },
            currentDocument: create ? { exists: false } : undefined,
          }),
          delete: path => writes.push({ delete: this.root + '/' + path }),
        });
        await this.request(':commit', { transaction, writes });
        return result;
      } catch (error) {
        await this.request(':rollback', { transaction }).catch(() => {});
        if (!(error instanceof Retryable)) throw error;
        if (attempt === 3) throw conflict('Dữ liệu vừa thay đổi. Vui lòng thử lại.');
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1) + Math.random() * 25));
      }
    }
    throw conflict('Dữ liệu vừa thay đổi. Vui lòng thử lại.');
  }
}

