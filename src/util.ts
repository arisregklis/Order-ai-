/** UTC ISO 8601 without milliseconds, e.g. 2026-12-01T17:41:02Z (spec section 5). */
export function iso(d: Date): string {
  return d.toISOString().slice(0, 19) + 'Z';
}

export function addSeconds(d: Date, s: number): Date {
  return new Date(d.getTime() + s * 1000);
}

/** Random ID with 128 bits of entropy, e.g. d_3f2a… (spec: at least 128 bits). */
export function randomId(prefix: string): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return prefix + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function randomToken(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Length-independent comparison of two strings. */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Untrusted free text: drop control characters, collapse whitespace, cut to max. */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return Array.from(s).slice(0, max).join('');
}

/** 4,50 € style used in Greek. */
export function euro(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',') + ' €';
}

export function parseJson<T>(s: string | null | undefined, d: T): T {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
}
