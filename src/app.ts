import type { AiServices } from './ai/types';
import { checkTable, isShopOpen, makeCtx, requireShopOpen, requireTable, type Ctx } from './context';
import { applyAnswer, applyTapOps, loadDraft, newDraft, renderDraft, requireOpen, saveDraft } from './draft';
import type { Env } from './env';
import { ApiError, errorResponse, json, readJson } from './http';
import { loadMenu, publicMenu } from './menu';
import { cancelOrder, confirmOrder, getOrder } from './orders';
import { NOTIFY_CLIENT_JS } from './notify';
import { customerPage, CUSTOMER_JS, errorPage, STAFF_JS, staffPage } from './pages';
import { hit, LIMITS } from './ratelimit';
import { STAFF_NOTIFY_JS, STAFF_SW_JS } from './staff-notify';
import { handleStaffApi, staffAllowed } from './staff';
import { iso } from './util';
import { handleVoice } from './voice';

export interface Deps {
  ai: AiServices;
  now?: () => Date;
}

export async function handleRequest(req: Request, env: Env, deps: Deps): Promise<Response> {
  const ctx = makeCtx(env, deps.ai, deps.now ? deps.now() : new Date());
  const url = new URL(req.url);
  try {
    return await route(ctx, req, url);
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e);
    // Never log request bodies, transcripts or notes (spec section 10).
    console.error('unhandled error', e instanceof Error ? e.name : typeof e);
    return json({ error: { code: 'internal', message: 'Internal error' } }, 500);
  }
}

async function route(ctx: Ctx, req: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  const m = req.method;
  const parts = path.split('/').filter(Boolean);

  // ---- pages ----
  if (m === 'GET' && parts[0] === 't' && parts.length === 2) {
    try {
      await checkTable(ctx, parts[1], url.searchParams.get('k') ?? '');
    } catch {
      return errorPage();
    }
    return customerPage(ctx.cfg.transcriptRetentionDays);
  }
  if (m === 'GET' && path === '/static/customer.js') return new Response(CUSTOMER_JS + NOTIFY_CLIENT_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });
  if (m === 'GET' && path === '/static/staff.js') {
    if (!staffAllowed(ctx, url)) throw new ApiError('staff_access_not_configured');
    // Notification helper first: it defines window.staffNotify, which the page script calls.
    return new Response(STAFF_NOTIFY_JS + STAFF_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });
  }
  if (m === 'GET' && path === '/staff-sw.js') {
    // Service worker for staff notifications (scope /staff). Never cached, so updates apply at once.
    if (!staffAllowed(ctx, url)) throw new ApiError('staff_access_not_configured');
    return new Response(STAFF_SW_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
  }
  if (m === 'GET' && path === '/staff') {
    if (!staffAllowed(ctx, url)) throw new ApiError('staff_access_not_configured');
    return staffPage();
  }
  if (parts[0] === 'staff' && parts[1] === 'api') return handleStaffApi(ctx, req, url, parts.slice(2));

  // ---- customer API ----
  if (parts[0] !== 'api') throw new ApiError('not_found');
  const tableId = await requireTable(ctx, req.headers.get('x-table-token'));
  const rest = parts.slice(1);

  if (m === 'GET' && rest.length === 1 && rest[0] === 'menu') {
    await hit(ctx.db, ctx.now, `read:table:${tableId}`, LIMITS.read);
    const menu = await loadMenu(ctx.db);
    return json({ table: tableId, currency: 'EUR', ordering_open: await isShopOpen(ctx), ...publicMenu(menu) });
  }

  if (m === 'POST' && rest.length === 1 && rest[0] === 'voice') return handleVoice(ctx, tableId, req);

  if (rest[0] === 'drafts') {
    if (m === 'POST' && rest.length === 1) {
      await requireShopOpen(ctx);
      await hit(ctx.db, ctx.now, `drafts:table:${tableId}`, LIMITS.draftCreate);
      const body = await readJson(req);
      const menu = await loadMenu(ctx.db);
      const d = newDraft(tableId);
      applyTapOps(d, menu, body.ops, ctx.cfg.maxLinesPerDraft, true);
      await saveDraft(ctx, d);
      return json(renderDraft(d, menu), 201);
    }
    if (rest.length >= 2) {
      const id = rest[1];
      if (m === 'GET' && rest.length === 2) {
        // Read back after a page reload. Not in the v0.3 spec; added so the page can recover.
        await hit(ctx.db, ctx.now, `read:table:${tableId}`, LIMITS.read);
        return json(renderDraft(await loadDraft(ctx, tableId, id), await loadMenu(ctx.db)));
      }
      await hit(ctx.db, ctx.now, `edit:table:${tableId}`, LIMITS.draftEdit);
      const d = await loadDraft(ctx, tableId, id);
      if (m === 'DELETE' && rest.length === 2) {
        requireOpen(d);
        const r = await ctx.db
          .prepare(`UPDATE drafts SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ? AND table_id = ? AND status = 'open'`)
          .bind(iso(ctx.now), d.id, tableId)
          .run();
        if (!r.meta.changes) throw new ApiError('draft_closed');
        return json({ draft_id: d.id, status: 'cancelled' });
      }
      if ((m === 'PATCH' && rest.length === 2) || (m === 'POST' && rest.length === 3 && rest[2] === 'answer')) {
        requireOpen(d);
        const body = await readJson(req);
        const menu = await loadMenu(ctx.db);
        if (m === 'PATCH') applyTapOps(d, menu, body.ops, ctx.cfg.maxLinesPerDraft, false);
        else applyAnswer(d, menu, body);
        if (!(await saveDraft(ctx, d))) throw new ApiError('changed', { draft: renderDraft(await loadDraft(ctx, tableId, id), menu) });
        return json(renderDraft(d, menu));
      }
    }
  }

  if (rest[0] === 'orders') {
    if (m === 'POST' && rest.length === 1) return confirmOrder(ctx, tableId, req, await readJson(req));
    if (m === 'GET' && rest.length === 2) {
      await hit(ctx.db, ctx.now, `read:table:${tableId}`, LIMITS.read);
      return getOrder(ctx, tableId, rest[1]);
    }
    if (m === 'POST' && rest.length === 3 && rest[2] === 'cancel') {
      await hit(ctx.db, ctx.now, `edit:table:${tableId}`, LIMITS.draftEdit);
      return cancelOrder(ctx, tableId, rest[1]);
    }
  }
  throw new ApiError('not_found');
}
