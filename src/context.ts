import type { AiServices } from './ai/types';
import { loadConfig, type Config, type Env } from './env';
import { ApiError } from './http';
import { addSeconds, iso, safeEqual } from './util';

export interface Ctx {
  env: Env;
  db: D1Database;
  cfg: Config;
  ai: AiServices;
  now: Date;
}

export function makeCtx(env: Env, ai: AiServices, now: Date): Ctx {
  return { env, db: env.DB, cfg: loadConfig(env), ai, now };
}

/** Validates `X-Table-Token: {tableId}.{token}` (or the pieces from a page URL). */
export async function requireTable(ctx: Ctx, header: string | null): Promise<number> {
  if (!header) throw new ApiError('bad_table');
  const dot = header.indexOf('.');
  if (dot < 1) throw new ApiError('bad_table');
  return checkTable(ctx, header.slice(0, dot), header.slice(dot + 1));
}

export async function checkTable(ctx: Ctx, idText: string, token: string): Promise<number> {
  if (!/^\d{1,6}$/.test(idText) || !token || token.length > 200) throw new ApiError('bad_table');
  const row = await ctx.db
    .prepare('SELECT token FROM shop_tables WHERE id = ? AND active = 1')
    .bind(Number(idText))
    .first<{ token: string }>();
  if (!row || !safeEqual(row.token, token)) throw new ApiError('bad_table');
  return Number(idText);
}

/** Open = "Taking orders" on AND the staff page polled within STAFF_OFFLINE_SEC (spec 6, 7.1). */
export async function isShopOpen(ctx: Ctx): Promise<boolean> {
  const s = await ctx.db.prepare('SELECT accepting, last_seen_at FROM shop_state WHERE id = 1').first<{ accepting: number; last_seen_at: string | null }>();
  if (!s || !s.accepting || !s.last_seen_at) return false;
  return s.last_seen_at >= iso(addSeconds(ctx.now, -ctx.cfg.staffOfflineSec));
}

export async function requireShopOpen(ctx: Ctx) {
  if (!(await isShopOpen(ctx))) throw new ApiError('shop_closed');
}
