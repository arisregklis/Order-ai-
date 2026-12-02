import { ApiError, type ErrorCode } from './http';
import { addSeconds, iso } from './util';

export interface Limit {
  name: string;
  windowSec: number;
  max: number;
}

/** Start of the fixed window that contains `now`. */
function windowStart(now: Date, windowSec: number): Date {
  const ms = windowSec * 1000;
  return new Date(Math.floor(now.getTime() / ms) * ms);
}

/**
 * Counts one call against each limit in turn, atomically (INSERT … ON CONFLICT … RETURNING),
 * and throws at the first one exceeded. Section 10.
 */
export async function hit(db: D1Database, now: Date, scope: string, limits: Limit[], code: ErrorCode = 'rate_limited') {
  for (const l of limits) {
    const start = windowStart(now, l.windowSec);
    const key = `${scope}:${l.name}:${iso(start)}`;
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2)
         ON CONFLICT(key) DO UPDATE SET count = count + 1 RETURNING count`,
      )
      .bind(key, iso(addSeconds(start, l.windowSec)))
      .first<{ count: number }>();
    if (!row || row.count > l.max) throw new ApiError(code, { retry_after_sec: Math.ceil((start.getTime() + l.windowSec * 1000 - now.getTime()) / 1000) });
  }
}

export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;

export const LIMITS = {
  voice: [
    { name: 'm', windowSec: MINUTE, max: 6 },
    { name: 'h', windowSec: HOUR, max: 60 },
  ],
  draftCreate: [{ name: 'm', windowSec: MINUTE, max: 10 }],
  draftEdit: [{ name: 'm', windowSec: MINUTE, max: 60 }],
  orderCreate: [
    { name: 'm', windowSec: MINUTE, max: 5 },
    { name: 'h', windowSec: HOUR, max: 20 },
  ],
  read: [{ name: 'm', windowSec: MINUTE, max: 120 }],
} satisfies Record<string, Limit[]>;
