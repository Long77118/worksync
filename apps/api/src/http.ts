import type { Context } from 'hono';
import type { ZodType } from 'zod';

export class AppError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503, public code: string, message: string) {
    super(message);
  }
}
export function must<T>(value: T | null | undefined, message = 'Không tìm thấy dữ liệu.'): T {
  if (value == null) throw new AppError(404, 'NOT_FOUND', message);
  return value;
}
export function requireThat(condition: unknown, error: AppError): asserts condition {
  if (!condition) throw error;
}
export async function body<T>(c: Context, schema: ZodType<T>): Promise<T> {
  if (!c.req.header('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new AppError(400, 'INPUT', 'Yêu cầu phải dùng JSON.');
  }
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new AppError(400, 'INPUT', 'Dữ liệu gửi chưa đúng định dạng.');
  return parsed.data;
}
export const conflict = (message: string) => new AppError(409, 'CONFLICT', message);
export const denied = (message: string) => new AppError(403, 'FORBIDDEN', message);
export const iso = () => new Date().toISOString();

