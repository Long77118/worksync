import { AppError, conflict } from './http';
import type { Database, Query, Transaction } from './store';

type SqlValue = string | number | null;
interface Result<T> { results: T[] }
interface Statement {
  bind(...values: SqlValue[]): Statement;
  all<T>(): Promise<Result<T>>;
}
export interface D1Binding {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<Result<unknown>[]>;
}

interface DocumentRow { collection: string; id: string; body: string }
interface State { revision: number; imported_digest: string | null }

const operators = {
  EQUAL: '=', LESS_THAN: '<', LESS_THAN_OR_EQUAL: '<=', GREATER_THAN_OR_EQUAL: '>=',
};
const documentKey = (collection: string, id: string) => collection + '/' + id;
const unavailable = () => new AppError(503, 'DATABASE', 'Không thể truy cập dữ liệu lúc này.');

function documentPath(path: string) {
  const [collection, id, ...extra] = path.split('/');
  if (!collection || !id || extra.length) throw new Error('Invalid WorkSync document path.');
  return [collection, id] as const;
}

function fieldExpression(field: string) {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(field)) throw new Error('Invalid WorkSync query field.');
  return "json_extract(body, '$." + field + "')";
}
const fieldPresent = (field: string) => "json_type(body, '$." + field + "') IS NOT NULL";

function sqlValue(value: unknown): SqlValue {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return Number(value);
  throw new Error('Unsupported WorkSync query value.');
}

function revisionConflict(error: unknown) {
  for (let reason = error; reason instanceof Error; reason = reason.cause) {
    if (reason.message.includes('worksync_revision_conflict')) return true;
  }
  return false;
}

export class D1Store implements Database {
  constructor(private readonly binding: D1Binding, private readonly onRetry?: () => void) {}

  private async select<T>(sql: string, ...values: SqlValue[]) {
    try {
      return (await this.binding.prepare(sql).bind(...values).all<T>()).results;
    } catch {
      throw unavailable();
    }
  }

  private async state() {
    const [state] = await this.select<State>('SELECT revision, imported_digest FROM worksync_state WHERE id = 1');
    if (!state?.imported_digest) throw unavailable();
    return state;
  }

  async ready() { await this.state(); }

  async get<T>(path: string) { return (await this.getMany<T>([path]))[0]; }

  async getMany<T>(paths: string[]): Promise<(T | null)[]> {
    if (!paths.length) return [];
    const keys = [...new Set(paths)].map(documentPath);
    const rows = await this.select<DocumentRow>(`
      SELECT d.collection, d.id, d.body
      FROM json_each(?) AS requested
      CROSS JOIN worksync_documents AS d
        ON d.collection = json_extract(requested.value, '$[0]') AND d.id = json_extract(requested.value, '$[1]')
    `, JSON.stringify(keys));
    const documents = new Map(rows.map(row => [documentKey(row.collection, row.id), JSON.parse(row.body) as T]));
    return paths.map(path => documents.get(path) ?? null);
  }

  async query<T>(collection: string, options: Query = {}) {
    const predicates = ['collection = ?'];
    const values: SqlValue[] = [collection];
    for (const { field, op, value } of options.filters ?? []) {
      const expression = fieldExpression(field);
      predicates.push(fieldPresent(field), expression + (value === null && op === 'EQUAL' ? ' IS NULL' : ' ' + operators[op] + ' ?'));
      if (value !== null || op !== 'EQUAL') values.push(sqlValue(value));
    }
    const range = options.documentIdRange;
    if (range) {
      predicates.push('id BETWEEN ? AND ?');
      values.push(range.from, range.to);
    }
    const order = options.order;
    const sort = order ? fieldExpression(order.field) : 'id';
    if (order) predicates.push(fieldPresent(order.field));
    const direction = order?.descending ? ' DESC' : ' ASC';
    let sql = 'SELECT id, body FROM worksync_documents WHERE ' + predicates.join(' AND ')
      + ' ORDER BY ' + sort + direction + (order ? ', id' + direction : '');
    if (options.limit !== undefined) {
      sql += ' LIMIT ?';
      values.push(options.limit);
    }
    const rows = await this.select<Pick<DocumentRow, 'id' | 'body'>>(sql, ...values);
    return rows.map(row => {
      const body = JSON.parse(row.body);
      return (range ? { ...body, id: row.id } : body) as T;
    });
  }

  async transaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) {
        this.onRetry?.();
        await new Promise(resolve => setTimeout(resolve, 25 * attempt + Math.random() * 25));
      }
      const { revision } = await this.state();
      const writes: Statement[] = [];
      let value: T;
      try {
        value = await operation({
          get: this.get.bind(this),
          getMany: this.getMany.bind(this),
          query: this.query.bind(this),
          set: (path, object, create) => {
            const insert = 'INSERT INTO worksync_documents (collection, id, body) VALUES (?, ?, ?)';
            const update = ' ON CONFLICT(collection, id) DO UPDATE SET body = excluded.body';
            writes.push(this.binding.prepare(insert + (create ? '' : update))
              .bind(...documentPath(path), JSON.stringify(object)));
          },
          delete: path => writes.push(this.binding.prepare('DELETE FROM worksync_documents WHERE collection = ? AND id = ?')
            .bind(...documentPath(path))),
        });
      } catch (error) {
        if ((await this.state()).revision !== revision) continue;
        throw error;
      }

      if (!writes.length) {
        if ((await this.state()).revision === revision) return value;
        continue;
      }

      // Every write advances the same revision in the atomic D1 batch. A stale
      // snapshot fails the CHECK before any document or audit can be committed.
      const guard = this.binding.prepare(
        'UPDATE worksync_state SET revision = CASE WHEN revision = ? THEN revision + 1 ELSE -1 END WHERE id = 1'
      ).bind(revision);
      try {
        await this.binding.batch([guard, ...writes]);
        return value;
      } catch (error) {
        if (!revisionConflict(error)) {
          if (error instanceof Error && error.message.includes('UNIQUE constraint failed: worksync_documents.')) {
            throw conflict('Bản ghi đã tồn tại. Vui lòng tải lại.');
          }
          throw unavailable();
        }
      }
    }
    throw conflict('Dữ liệu vừa thay đổi. Vui lòng thử lại.');
  }
}
