import { isShopOpen, type Ctx } from './context';
import { ApiError, json, readJson } from './http';
import { cleanText, iso, parseJson, randomToken } from './util';

/** How far each staff check looks back before its `since` time (review: missed orders). */
export const SINCE_OVERLAP_MS = 10_000;

/**
 * TODO(launch blocker): staff access control is undecided (spec sections 7, 10, 15).
 * Until it is, every staff route is refused unless STAFF_ACCESS_MODE is exactly "dev-open"
 * AND the request is addressed to localhost. This keeps a deployed Worker closed by default.
 */
export function staffAllowed(ctx: Ctx, url: URL): boolean {
  if (ctx.env.STAFF_ACCESS_MODE !== 'dev-open') return false;
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

export async function handleStaffApi(ctx: Ctx, req: Request, url: URL, parts: string[]): Promise<Response> {
  if (!staffAllowed(ctx, url)) throw new ApiError('staff_access_not_configured');
  const m = req.method;
  // parts: after /staff/api/
  if (m === 'GET' && parts.length === 1 && parts[0] === 'orders') return pollOrders(ctx, req, url);
  if (m === 'PUT' && parts.length === 1 && parts[0] === 'shop') return setShop(ctx, await readJson(req));
  if (m === 'POST' && parts.length === 3 && parts[0] === 'orders') return orderAction(ctx, parts[1], parts[2], req);
  if (m === 'PATCH' && parts.length === 2 && parts[0] === 'items') return setItemAvailable(ctx, parts[1], await readJson(req));
  if (m === 'PUT' && parts.length === 1 && parts[0] === 'menu') return replaceMenu(ctx, await readJson(req));
  if (m === 'POST' && parts.length === 3 && parts[0] === 'tables' && parts[2] === 'rotate') return rotateTable(ctx, parts[1], url);
  if (m === 'GET' && parts.length === 1 && parts[0] === 'summary') return summary(ctx, url);
  throw new ApiError('not_found');
}

/**
 * GET /staff/api/orders?since=… (7.3). Also the heartbeat, but only when the page says its
 * shift is started (sound unlocked) with `X-Staff-Shift: active` (review finding 4), and the
 * write happens at most every 10 s instead of on every poll (review finding 8).
 */
async function pollOrders(ctx: Ctx, req: Request, url: URL): Promise<Response> {
  const now = iso(ctx.now);
  if (req.headers.get('x-staff-shift') === 'active') {
    await ctx.db
      .prepare('UPDATE shop_state SET last_seen_at = ?1 WHERE id = 1 AND (last_seen_at IS NULL OR last_seen_at < ?2)')
      .bind(now, iso(new Date(ctx.now.getTime() - ctx.cfg.heartbeatWriteSec * 1000)))
      .run();
  }
  const sinceRaw = url.searchParams.get('since');
  let since: string;
  if (sinceRaw) {
    const d = new Date(sinceRaw);
    if (Number.isNaN(d.getTime())) throw new ApiError('bad_request');
    // Look back a little: an order stamped just before the last check but saved just after it
    // would otherwise never be fetched. The page keys orders by id, so repeats are harmless.
    since = iso(new Date(d.getTime() - SINCE_OVERLAP_MS));
  } else {
    since = iso(new Date(ctx.now.getTime() - 24 * 3600 * 1000));
  }
  const [orders, lines, state] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM orders WHERE updated_at >= ? ORDER BY id LIMIT 500').bind(since),
    ctx.db
      .prepare('SELECT ol.* FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE o.updated_at >= ? ORDER BY ol.order_id, ol.position')
      .bind(since),
    ctx.db.prepare('SELECT accepting FROM shop_state WHERE id = 1'),
  ]);
  const byOrder = new Map<number, unknown[]>();
  for (const l of lines.results as Record<string, unknown>[]) {
    const arr = byOrder.get(Number(l.order_id)) ?? [];
    arr.push({
      position: l.position,
      name: l.item_name,
      variant: l.variant_name,
      qty: l.qty,
      options: staffOptions(l.options_json as string),
      note: l.note, // customer note: untrusted, render with textContent
      unit_cents: l.unit_cents,
    });
    byOrder.set(Number(l.order_id), arr);
  }
  return json({
    now,
    accepting: (state.results[0] as { accepting: number } | undefined)?.accepting === 1,
    ordering_open: await isShopOpen(ctx),
    orders: (orders.results as Record<string, unknown>[]).map((o) => ({
      id: o.public_id,
      number: o.id,
      table: o.table_id,
      status: o.status,
      source: o.source,
      sent_at: o.sent_at,
      decided_at: o.decided_at,
      updated_at: o.updated_at,
      total_cents: o.total_cents,
      transcript: o.transcript,
      reject_reason: o.reject_reason,
      cancelled_by: o.cancelled_by,
      lines: byOrder.get(Number(o.id)) ?? [],
    })),
  });
}

async function setShop(ctx: Ctx, body: Record<string, unknown>): Promise<Response> {
  if (typeof body.accepting !== 'boolean') throw new ApiError('bad_request');
  await ctx.db.prepare('UPDATE shop_state SET accepting = ? WHERE id = 1').bind(body.accepting ? 1 : 0).run();
  return json({ accepting: body.accepting, ordering_open: await isShopOpen(ctx) });
}

/** First tap wins (7.3): every change is conditional on the current status. */
const TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  accept: { from: ['sent', 'unanswered'], to: 'accepted' },
  reject: { from: ['sent', 'unanswered'], to: 'rejected' },
  cancel: { from: ['accepted'], to: 'cancelled' },
  done: { from: ['accepted'], to: 'done' },
};

async function orderAction(ctx: Ctx, id: string, action: string, req: Request): Promise<Response> {
  const t = TRANSITIONS[action];
  if (!t) throw new ApiError('not_found');
  if (!/^o_[0-9a-f]{32}$/.test(id)) throw new ApiError('not_found');
  let reason: string | null = null;
  let note: string | null = null;
  if (action === 'reject') {
    const body = await readJson(req);
    if (typeof body.reason !== 'string' || !['sold_out', 'closing', 'no_customer', 'other'].includes(body.reason)) throw new ApiError('bad_request');
    reason = body.reason;
    note = cleanText(body.note, 200);
  }
  const now = iso(ctx.now);
  const placeholders = t.from.map(() => '?').join(',');
  const r = await ctx.db
    .prepare(
      `UPDATE orders SET status = ?, updated_at = ?,
         decided_at = CASE WHEN ? IN ('accepted','rejected') THEN ? ELSE decided_at END,
         reject_reason = COALESCE(?, reject_reason), reject_note = COALESCE(?, reject_note),
         cancelled_by = CASE WHEN ? = 'cancelled' THEN 'staff' ELSE cancelled_by END
       WHERE public_id = ? AND status IN (${placeholders})`,
    )
    .bind(t.to, now, t.to, now, reason, note, t.to, id, ...t.from)
    .run();
  if (!r.meta.changes) {
    const cur = await ctx.db.prepare('SELECT status FROM orders WHERE public_id = ?').bind(id).first<{ status: string }>();
    if (!cur) throw new ApiError('not_found');
    throw new ApiError('already_handled', { status: cur.status });
  }
  return json({ status: t.to });
}

async function setItemAvailable(ctx: Ctx, id: string, body: Record<string, unknown>): Promise<Response> {
  if (typeof body.available !== 'boolean') throw new ApiError('bad_request');
  const r = await ctx.db.prepare('UPDATE items SET available = ? WHERE id = ?').bind(body.available ? 1 : 0, id).run();
  if (!r.meta.changes) throw new ApiError('not_found');
  return json({ id, available: body.available });
}

/**
 * Order line options as a list of { label, value, price_cents }. Lines written before migration
 * 0002 stored a { name: value } map without prices; those are converted.
 */
function staffOptions(raw: string): { label: string; value: string; price_cents: number }[] {
  const v = parseJson<unknown>(raw, []);
  if (Array.isArray(v)) {
    return v
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).value === 'string')
      .map((x) => ({ label: String(x.label ?? x.option ?? ''), value: String(x.value), price_cents: Number(x.price_cents) || 0 }));
  }
  if (v && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).flatMap(([name, val]) =>
      (Array.isArray(val) ? val : [val]).filter((x) => typeof x === 'string').map((x) => ({ label: name, value: x as string, price_cents: 0 })),
    );
  }
  return [];
}

/**
 * PUT /staff/api/menu: upserts items, variants and options. Items and variants left out are
 * unlisted (listed = 0) rather than deleted, so drafts and past orders that refer to them stay
 * valid, but they are no longer offered. Options of the listed items are replaced.
 * Option fields: name, label?, question, values[], prices? { value: cents }, required?, multi?.
 */
async function replaceMenu(ctx: Ctx, body: Record<string, unknown>): Promise<Response> {
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 300) throw new ApiError('bad_request');
  const idRe = /^[a-z0-9_]{1,64}$/;
  const db = ctx.db;
  const stmts: D1PreparedStatement[] = [db.prepare('UPDATE items SET listed = 0'), db.prepare('UPDATE item_variants SET listed = 0')];
  const seenVariants = new Set<string>();
  items.forEach((raw, i) => {
    const it = raw as Record<string, unknown>;
    if (!it || typeof it.id !== 'string' || !idRe.test(it.id) || typeof it.name !== 'string' || !it.name.trim()) throw new ApiError('bad_request');
    const variants = it.variants;
    if (!Array.isArray(variants) || variants.length === 0) throw new ApiError('bad_request');
    const aliases = Array.isArray(it.aliases) ? it.aliases.filter((a) => typeof a === 'string').slice(0, 20) : [];
    stmts.push(
      db
        .prepare(
          `INSERT INTO items (id, name_el, category, description, aliases, sort_order, available, listed) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT(id) DO UPDATE SET name_el = excluded.name_el, category = excluded.category, description = excluded.description,
             aliases = excluded.aliases, sort_order = excluded.sort_order, available = excluded.available, listed = 1`,
        )
        .bind(
          it.id,
          it.name.trim(),
          typeof it.category === 'string' ? it.category.trim() : null,
          typeof it.description === 'string' && it.description.trim() ? it.description.trim().slice(0, 200) : null,
          JSON.stringify(aliases),
          i,
          it.available === false ? 0 : 1,
        ),
    );
    variants.forEach((rv, j) => {
      const v = rv as Record<string, unknown>;
      if (!v || typeof v.id !== 'string' || !idRe.test(v.id) || seenVariants.has(v.id) || typeof v.name !== 'string') throw new ApiError('bad_request');
      if (typeof v.price_cents !== 'number' || !Number.isInteger(v.price_cents) || v.price_cents < 0 || v.price_cents > 1_000_000) throw new ApiError('bad_request');
      seenVariants.add(v.id);
      stmts.push(
        db
          .prepare(
            `INSERT INTO item_variants (id, item_id, name_el, price_cents, is_default, sort_order, listed) VALUES (?, ?, ?, ?, ?, ?, 1)
             ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, name_el = excluded.name_el, price_cents = excluded.price_cents,
               is_default = excluded.is_default, sort_order = excluded.sort_order, listed = 1`,
          )
          .bind(v.id, it.id, v.name, v.price_cents, v.default === true ? 1 : 0, j),
      );
    });
    stmts.push(db.prepare('DELETE FROM item_options WHERE item_id = ?').bind(it.id));
    const options = Array.isArray(it.options) ? it.options : [];
    const seenOptions = new Set<string>();
    options.forEach((ro, k) => {
      const o = ro as Record<string, unknown>;
      if (!o || typeof o.name !== 'string' || !idRe.test(o.name) || seenOptions.has(o.name) || typeof o.question !== 'string' || !Array.isArray(o.values) || !o.values.every((x) => typeof x === 'string'))
        throw new ApiError('bad_request');
      seenOptions.add(o.name);
      const prices: Record<string, number> = {};
      if (o.prices !== undefined) {
        if (!o.prices || typeof o.prices !== 'object' || Array.isArray(o.prices)) throw new ApiError('bad_request');
        for (const [val, c] of Object.entries(o.prices as Record<string, unknown>)) {
          if (!(o.values as string[]).includes(val) || typeof c !== 'number' || !Number.isInteger(c) || c < 0 || c > 1_000_000) throw new ApiError('bad_request');
          if (c > 0) prices[val] = c;
        }
      }
      stmts.push(
        db
          .prepare('INSERT INTO item_options (item_id, name, label_el, question_el, values_json, prices_json, required, multi, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(
            it.id,
            o.name,
            typeof o.label === 'string' && o.label.trim() ? o.label.trim() : null,
            o.question,
            JSON.stringify(o.values),
            JSON.stringify(prices),
            o.required === true ? 1 : 0,
            o.multi === true ? 1 : 0,
            k,
          ),
      );
    });
  });
  await db.batch(stmts);
  return json({ items: items.length });
}

async function rotateTable(ctx: Ctx, idText: string, url: URL): Promise<Response> {
  if (!/^\d{1,6}$/.test(idText)) throw new ApiError('not_found');
  const token = randomToken();
  const r = await ctx.db.prepare('UPDATE shop_tables SET token = ? WHERE id = ?').bind(token, Number(idText)).run();
  if (!r.meta.changes) throw new ApiError('not_found');
  return json({ table: Number(idText), qr_url: `${url.origin}/t/${idText}?k=${encodeURIComponent(token)}` });
}

/** GET /staff/api/summary?date=YYYY-MM-DD. Day boundaries are UTC for now (time zone not decided in the spec). */
async function summary(ctx: Ctx, url: URL): Promise<Response> {
  const date = url.searchParams.get('date') ?? iso(ctx.now).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError('bad_request');
  const from = `${date}T00:00:00Z`;
  const to = iso(new Date(new Date(from).getTime() + 86400000));
  const [byStatus, bySource, timing] = await ctx.db.batch([
    ctx.db.prepare('SELECT status, COUNT(*) AS n FROM orders WHERE sent_at >= ? AND sent_at < ? GROUP BY status').bind(from, to),
    ctx.db.prepare('SELECT source, COUNT(*) AS n FROM orders WHERE sent_at >= ? AND sent_at < ? GROUP BY source').bind(from, to),
    ctx.db
      .prepare(
        `SELECT AVG(strftime('%s', decided_at) - strftime('%s', sent_at)) AS avg_sec FROM orders
         WHERE sent_at >= ? AND sent_at < ? AND decided_at IS NOT NULL AND status IN ('accepted','done')`,
      )
      .bind(from, to),
  ]);
  const toObj = (rows: unknown[], k: string) => Object.fromEntries((rows as Record<string, unknown>[]).map((r) => [r[k], r.n]));
  const avg = (timing.results[0] as { avg_sec: number | null } | undefined)?.avg_sec;
  return json({
    date,
    time_zone: 'UTC',
    by_status: toObj(byStatus.results, 'status'),
    by_source: toObj(bySource.results, 'source'),
    avg_seconds_to_accept: avg === null || avg === undefined ? null : Math.round(avg),
  });
}
