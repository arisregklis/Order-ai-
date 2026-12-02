import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { advance, call, cron, openShop, seed } from './helpers';

beforeEach(async () => {
  await seed();
  await openShop();
});

async function sentOrder() {
  const d = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
  return (await call('POST', '/api/orders', { body: { draft_id: d.json.draft_id }, headers: { 'Idempotency-Key': crypto.randomUUID() } })).json.order_id;
}
const status = async (id: string) => env.DB.prepare('SELECT status, updated_at FROM orders WHERE public_id = ?').bind(id).first<{ status: string; updated_at: string }>();

describe('scheduled job', () => {
  it('moves sent → unanswered after 3 min and → missed after 15 min, setting updated_at', async () => {
    const id = await sentOrder();
    advance(179);
    await cron();
    expect((await status(id))!.status).toBe('sent');
    advance(2);
    await cron();
    const u = await status(id);
    expect(u!.status).toBe('unanswered');
    expect(u!.updated_at).toBe('2026-12-01T17:43:01Z');
    advance(15 * 60);
    await cron();
    expect((await status(id))!.status).toBe('missed');
  });

  it('expires idle drafts after 15 min and deletes closed drafts after 24 h', async () => {
    const d = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    advance(15 * 60 + 1);
    await cron();
    expect(await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.json.draft_id).first('status')).toBe('expired');
    advance(24 * 3600);
    await cron();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts').first('n')).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM draft_lines').first('n')).toBe(0);
  });

  it('clears order transcripts after 30 days but keeps the order and its source', async () => {
    const id = await sentOrder();
    await env.DB.prepare(`UPDATE orders SET transcript = 'κείμενο' WHERE public_id = ?`).bind(id).run();
    advance(30 * 86400 + 1);
    await cron();
    const o = await env.DB.prepare('SELECT transcript, source FROM orders WHERE public_id = ?').bind(id).first<{ transcript: string | null; source: string }>();
    expect(o).toEqual({ transcript: null, source: 'tap' });
  });

  it('deletes expired rate-limit counters', async () => {
    await call('GET', '/api/menu');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM rate_limits').first('n')).toBeGreaterThan(0);
    advance(3600 * 2);
    await cron();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM rate_limits').first('n')).toBe(0);
  });
});
