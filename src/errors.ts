function readString(source: object, key: string): string | null {
  if (!(key in source)) return null;
  const value: unknown = Reflect.get(source, key);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function describeBody(body: unknown): string | null {
  if (typeof body === 'string') {
    const trimmed = body.trim();
    if (!trimmed) return null;
    try {
      return describeBody(JSON.parse(trimmed)) ?? trimmed.slice(0, 200);
    } catch {
      return trimmed.slice(0, 200);
    }
  }
  if (!body || typeof body !== 'object') return null;
  for (const key of ['msg', 'err-msg', 'error_details', 'message', 'label', 'retMsg']) {
    const found = readString(body, key);
    if (found && found !== 'OK') return found;
  }
  if ('error' in body) {
    const error: unknown = Reflect.get(body, 'error');
    if (typeof error === 'string' && error.length > 0) return error;
    if (Array.isArray(error) && error.length > 0) return error.map(String).join('; ');
  }
  return null;
}

/**
 * Turn an exchange SDK failure into a readable message. Several Siebly SDKs reject
 * with a plain object such as `{ code, message, body }` rather than an Error, which
 * `String(err)` used to report as the unhelpful "[object Object]".
 */
export function formatExchangeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const body = 'body' in err ? describeBody(Reflect.get(err, 'body')) : null;
    const message = readString(err, 'message');
    const msg = readString(err, 'msg');
    const retMsg = readString(err, 'retMsg');
    const parts: string[] = [];
    if (message && !['OK', 'Bad Request', 'Not Found'].includes(message)) parts.push(message);
    if (body && !parts.includes(body)) parts.push(body);
    if (parts.length === 0 && msg) parts.push(msg);
    if (parts.length === 0 && retMsg && retMsg !== 'OK') parts.push(retMsg);
    if (parts.length === 0 && message) parts.push(message);
    if (parts.length > 0) return parts.join(': ');
    try {
      return JSON.stringify(err).slice(0, 200);
    } catch {
      return 'Unknown exchange error';
    }
  }
  if (typeof err === 'string' && err.trim()) return err;
  return 'Unknown exchange error';
}
