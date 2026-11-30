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
type QueryRow = Pick<DocumentRow, 'id' | 'body'>;
type DocumentRead = [collection: string, id: string, body: string | null];
type ObserveDocument = (...row: DocumentRead) => void;
type ObserveQuery = (sql: string, args: SqlValue[], rows: QueryRow[]) => void;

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
  private imported = false;

  constructor(private readonly binding: D1Binding, private readonly onRetry?: () => void) {}

  private async select<T>(sql: string, ...values: SqlValue[]) {
    try {
      return (await this.binding.prepare(sql).bind(...values).all<T>()).results;
    } catch {
      throw unavailable();
    }
  }

  async ready() {
    if (this.imported) return;
    const [state] = await this.select<{ imported_digest: string | null }>('SELECT imported_digest FROM worksync_state WHERE id = 1');
    if (!state?.imported_digest) throw unavailable();
    this.imported = true;
  }

  async get<T>(path: string) { return (await this.getMany<T>([path]))[0]; }

  getMany<T>(paths: string[]) { return this.readMany<T>(paths); }

  private async readMany<T>(paths: string[], observe?: ObserveDocument): Promise<(T | null)[]> {
    if (!paths.length) return [];
    const keys = [...new Set(paths)].map(documentPath);
    const rows = await this.select<DocumentRow>(`
      SELECT d.collection, d.id, d.body
      FROM json_each(?) AS requested
      CROSS JOIN worksync_documents AS d
        ON d.collection = json_extract(requested.value, '$[0]') AND d.id = json_extract(requested.value, '$[1]')
    `, JSON.stringify(keys));
    const documents = new Map<string, T>();
    const bodies = new Map(rows.map(row => [documentKey(row.collection, row.id), row.body]));
    for (const [collection, id] of keys) {
      const path = documentKey(collection, id);
      const body = bodies.get(path) ?? null;
      observe?.(collection, id, body);
      if (body !== null) documents.set(path, JSON.parse(body) as T);
    }
    return paths.map(path => documents.get(path) ?? null);
  }

  query<T>(collection: string, options?: Query) { return this.readQuery<T>(collection, options); }

  private async readQuery<T>(collection: string, options: Query = {}, observe?: ObserveQuery) {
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
    const rows = await this.select<QueryRow>(sql, ...values);
    observe?.(sql, values, rows);
    return rows.map(row => {
      const body = JSON.parse(row.body);
      return (range ? { ...body, id: row.id } : body) as T;
    });
  }

  async transaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T> {
    await this.ready();
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) {
        this.onRetry?.();
        await new Promise(resolve => setTimeout(resolve, 25 * attempt + Math.random() * 25));
      }
      const writes: Statement[] = [];
      const queryGuards: Statement[] = [];
      const observed = new Map<string, DocumentRead>();
      let inconsistent = false;
      const record: ObserveDocument = (collection, id, body) => {
        const path = documentKey(collection, id);
        const previous = observed.get(path);
        if (previous && previous[2] !== body) inconsistent = true;
        if (!previous) observed.set(path, [collection, id, body]);
      };
      let result: { value: T } | { error: unknown };
      try {
        const value = await operation({
          get: async <V>(path: string) => (await this.readMany<V>([path], record))[0],
          getMany: <V>(paths: string[]) => this.readMany<V>(paths, record),
          query: <V>(collection: string, options?: Query) => this.readQuery<V>(collection, options, (sql, args, rows) => {
            for (const row of rows) record(collection, row.id, row.body);
            // Re-run the same predicate and limit to detect inserts or removals that change the result.
            queryGuards.push(this.binding.prepare(`
              WITH current_rows AS (${sql}), expected AS (SELECT value AS id FROM json_each(?))
              UPDATE worksync_state SET revision = -1 WHERE id = 1 AND (
                EXISTS (SELECT id FROM current_rows EXCEPT SELECT id FROM expected)
                OR EXISTS (SELECT id FROM expected EXCEPT SELECT id FROM current_rows)
              )
            `).bind(...args, JSON.stringify(rows.map(row => row.id))));
          }),
          set: (path, object, create) => {
            const insert = 'INSERT INTO worksync_documents (collection, id, body) VALUES (?, ?, ?)';
            const update = ' ON CONFLICT(collection, id) DO UPDATE SET body = excluded.body';
            writes.push(this.binding.prepare(insert + (create ? '' : update))
              .bind(...documentPath(path), JSON.stringify(object)));
          },
          delete: path => writes.push(this.binding.prepare('DELETE FROM worksync_documents WHERE collection = ? AND id = ?')
            .bind(...documentPath(path))),
        });
        result = { value };
      } catch (error) {
        result = { error };
      }
      if (inconsistent) continue;

      const statements = [...queryGuards];
      // Detect changes to the documents this transaction actually read, including absent documents.
      // Use smaller parameters so a rolling schedule with many documents stays within the D1 limits.
      const pointGuard = this.binding.prepare(`
        UPDATE worksync_state SET revision = -1 WHERE id = 1 AND EXISTS (
          SELECT 1 FROM json_each(?) AS expected
          LEFT JOIN worksync_documents AS current
            ON current.collection = json_extract(expected.value, '$[0]') AND current.id = json_extract(expected.value, '$[1]')
          WHERE current.body IS NOT json_extract(expected.value, '$[2]')
        )
      `);
      let pending: string[] = [];
      let size = 2;
      for (const document of observed.values()) {
        const json = JSON.stringify(document);
        // A UTF-16 code unit needs at most three UTF-8 bytes.
        const bytes = 3 * json.length + 1;
        if (pending.length && size + bytes > 500_000) {
          statements.push(pointGuard.bind('[' + pending.join(',') + ']'));
          pending = [];
          size = 2;
        }
        pending.push(json);
        size += bytes;
      }
      if (pending.length) statements.push(pointGuard.bind('[' + pending.join(',') + ']'));

      if ('value' in result && writes.length) {
        // Keep the old Worker's guard valid during a rolling deployment or rollback.
        statements.push(this.binding.prepare('UPDATE worksync_state SET revision = revision + 1 WHERE id = 1'), ...writes);
      }
      try {
        if (statements.length) await this.binding.batch(statements);
      } catch (error) {
        if (revisionConflict(error)) continue;
        if (error instanceof Error && error.message.includes('UNIQUE constraint failed: worksync_documents.')) {
          throw conflict('Bản ghi đã tồn tại. Vui lòng tải lại.');
        }
        throw unavailable();
      }
      if ('error' in result) throw result.error;
      return result.value;
    }
    throw conflict('Dữ liệu vừa thay đổi. Vui lòng thử lại.');
  }
}
