export class HttpError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export function expect(ok: unknown, status: number, message: string): asserts ok {
  if (!ok) throw new HttpError(status, message);
}
export function nonempty(v: unknown, name: string, limit = 200): string {
  expect(typeof v === 'string' && v.trim().length > 0 && v.length <= limit, 422, '无效字段 ' + name);
  return v;
}
