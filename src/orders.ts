import { requireShopOpen, type Ctx } from './context';
import { loadDraft, pruneOptions, renderDraft, saveDraft } from './draft';
import { ApiError, json } from './http';
import { loadMenu, unitCents } from './menu';
import { hit, LIMITS } from './ratelimit';
import { iso, randomId } from './util';

const FINAL = new Set(['rejected', 'cancelled', 'missed', 'done']);

const MESSAGES: Record<string, string> = {
  sent: 'Η παραγγελία στάλθηκε, περιμένουμε το κατάστημα',
  unanswered: 'Παρακαλούμε ρωτήστε στον πάγκο',
  accepted: 'Έγινε δεκτή, έρχεται στο τραπέζι σας',
  rejected: 'Το κατάστημα δεν μπόρεσε να δεχτεί την παραγγελία',
  cancelled: 'Η παραγγελία ακυρώθηκε',
  missed: 'Παρακαλούμε ρωτήστε στον πάγκο',
  done: 'Καλή απόλαυση',
};

const REJECT_REASONS: Record<string, string> = {
  sold_out: 'κάτι εξαντλήθηκε',
  closing: 'το κατάστημα κλείνει',
  no_customer: 'δεν βρέθηκε πελάτης στο τραπέζι',
  other: 'άλλος λόγος',
};

interface OrderRow {
  id: number;
  public_id: string;
  draft_id: string;
  table_id: number;
  status: string;
  total_cents: number;
  reject_reason: string | null;
}

function orderSummary(o: OrderRow) {
  return { order_id: o.public_id, number: o.id, status: o.status, total_cents: o.total_cents };
}

/**
 * Customer view of an order (6.9). poll_after_ms tells the page when to ask again, so it keeps
 * polling through `unanswered` and `accepted` and stops only at a final status (review finding 1).
 */
function orderStatus(o: OrderRow) {
  const reason = o.status === 'rejected' && o.reject_reason ? REJECT_REASONS[o.reject_reason] : undefined;
  return {
    order_id: o.public_id,
    number: o.id,
    status: o.status,
    message: reason ? `${MESSAGES.rejected}: ${reason}` : MESSAGES[o.status] ?? '',
    final: FINAL.has(o.status),
    poll_after_ms: FINAL.has(o.status) ? null : o.status === 'accepted' ? 30000 : 5000,
  };
}

async function findByIdem(ctx: Ctx, key: string) {
  return ctx.db.prepare('SELECT * FROM orders WHERE idem_key = ?').bind(key).first<OrderRow>();
}

/** POST /api/orders (6.8). */
export async function confirmOrder(ctx: Ctx, tableId: number, req: Request, body: Record<string, unknown>): Promise<Response> {
  const key = req.headers.get('idempotency-key') ?? '';
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new ApiError('bad_request', { reason: 'idempotency_key' });
  if (typeof body.draft_id !== 'string') throw new ApiError('bad_request');

  // Step 1: a retry of a confirm that already worked returns the same order.
  const existing = await findByIdem(ctx, key);
  if (existing) {
    if (existing.table_id === tableId && existing.draft_id === body.draft_id) return json(orderSummary(existing), 200);
    throw new ApiError('bad_request', { reason: 'idempotency_key_reused' });
  }

  // Step 2
  await hit(ctx.db, ctx.now, `orders:table:${tableId}`, LIMITS.orderCreate);
  await requireShopOpen(ctx);

  for (let attempt = 0; attempt < 2; attempt++) {
    // Step 3
    const draft = await loadDraft(ctx, tableId, body.draft_id);
    if (draft.status === 'confirmed') {
      const o = await ctx.db.prepare('SELECT * FROM orders WHERE draft_id = ?').bind(draft.id).first<OrderRow>();
      if (o && o.table_id === tableId) {
        // Confirmed by a parallel request with a different key; don't create a second order.
        throw new ApiError('draft_closed', { order_id: o.public_id });
      }
    }
    if (draft.status !== 'open') throw new ApiError('draft_closed');
    const menu = await loadMenu(ctx.db);

    // Step 4: anything sold out, removed or repriced since it was shown (variant price or an
    // option surcharge) → 409 with the updated draft. Option values no longer offered are dropped.
    let changed = false;
    for (const l of draft.lines) {
      const item = menu.byId.get(l.item_id);
      const v = l.variant_id ? menu.variantById.get(l.variant_id) : undefined;
      if (!item?.available || (l.variant_id && (!v || !v.variant.listed))) {
        changed = true;
        continue;
      }
      if (pruneOptions(l, item)) changed = true;
      const unit = unitCents(menu, l);
      if (v && l.quoted_cents !== unit) {
        l.quoted_cents = unit;
        changed = true;
      }
    }
    if (changed) {
      draft.not_found = [];
      await saveDraft(ctx, draft);
      throw new ApiError('changed', { draft: renderDraft(draft, menu) });
    }
    const view = renderDraft(draft, menu);
    if (!view.ready_to_confirm) throw new ApiError('not_ready', { draft: view });

    // Steps 5 + 6 in one transaction. The waiting-orders cap is part of the INSERT condition, so
    // parallel confirms of different drafts can't exceed it (review finding 3).
    const publicId = randomId('o_');
    const now = iso(ctx.now);
    const db = ctx.db;
    const stmts: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO orders (public_id, draft_id, table_id, status, source, total_cents, transcript, idem_key, sent_at, updated_at)
           SELECT ?1, ?2, ?3, 'sent', ?4, ?5, ?6, ?7, ?8, ?8
           WHERE EXISTS (SELECT 1 FROM drafts WHERE id = ?2 AND table_id = ?3 AND status = 'open' AND version = ?9)
             AND (SELECT COUNT(*) FROM orders WHERE table_id = ?3 AND status IN ('sent','unanswered')) < ?10`,
        )
        .bind(publicId, draft.id, tableId, draft.used_voice ? 'voice' : 'tap', view.total_cents, draft.transcript, key, now, draft.version, ctx.cfg.maxOpenOrdersPerTable),
      ...view.lines.map((l) =>
        db
          .prepare(
            `INSERT INTO order_lines (order_id, position, variant_id, item_name, variant_name, qty, options_json, note, unit_cents, options_cents)
             SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM orders WHERE public_id = ?`,
          )
          // options_json keeps what the customer saw: each chosen value with its label and surcharge.
          .bind(l.position, l.variant_id, l.name, l.variant_name, l.qty, JSON.stringify(l.option_details), l.note, l.unit_cents, l.options_cents, publicId),
      ),
      db
        .prepare(`UPDATE drafts SET status = 'confirmed', version = version + 1, updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM orders WHERE public_id = ?)`)
        .bind(now, draft.id, publicId),
      db.prepare('SELECT * FROM orders WHERE public_id = ?').bind(publicId),
    ];
    let created: OrderRow | undefined;
    try {
      const res = await db.batch(stmts);
      created = res[res.length - 1].results[0] as OrderRow | undefined;
    } catch {
      // UNIQUE conflict on idem_key or draft_id: a parallel request won. Re-check from step 1.
      const again = await findByIdem(ctx, key);
      if (again && again.table_id === tableId && again.draft_id === body.draft_id) return json(orderSummary(again), 200);
      continue;
    }
    if (created) return json(orderSummary(created), 201);

    // Nothing inserted: either the draft changed meanwhile (retry) or the cap is reached.
    const open = await db
      .prepare(`SELECT COUNT(*) AS n FROM orders WHERE table_id = ? AND status IN ('sent','unanswered')`)
      .bind(tableId)
      .first<{ n: number }>();
    if ((open?.n ?? 0) >= ctx.cfg.maxOpenOrdersPerTable) throw new ApiError('rate_limited', { reason: 'too_many_waiting_orders' });
  }
  throw new ApiError('changed');
}

async function loadOrder(ctx: Ctx, tableId: number, id: string): Promise<OrderRow> {
  if (!/^o_[0-9a-f]{32}$/.test(id)) throw new ApiError('not_found');
  const o = await ctx.db.prepare('SELECT * FROM orders WHERE public_id = ? AND table_id = ?').bind(id, tableId).first<OrderRow>();
  if (!o) throw new ApiError('not_found');
  return o;
}

/** GET /api/orders/{id} (6.9) */
export async function getOrder(ctx: Ctx, tableId: number, id: string): Promise<Response> {
  return json(orderStatus(await loadOrder(ctx, tableId, id)));
}

/** POST /api/orders/{id}/cancel (6.10): only while sent or unanswered. */
export async function cancelOrder(ctx: Ctx, tableId: number, id: string): Promise<Response> {
  const o = await loadOrder(ctx, tableId, id);
  const now = iso(ctx.now);
  const r = await ctx.db
    .prepare(
      `UPDATE orders SET status = 'cancelled', cancelled_by = 'customer', decided_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('sent','unanswered')`,
    )
    .bind(now, now, o.id)
    .run();
  if (!r.meta.changes) throw new ApiError('already_handled', { status: (await loadOrder(ctx, tableId, id)).status });
  return json({ order_id: o.public_id, status: 'cancelled' });
}
