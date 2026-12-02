import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { createFakeAi } from '../src/ai/fake';
import { advance, call, clock, openShop, seed, staff } from './helpers';

beforeEach(seed);

async function order() {
  await openShop();
  const d = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1, note: 'ζεστό' }] } });
  const o = await call('POST', '/api/orders', { body: { draft_id: d.json.draft_id }, headers: { 'Idempotency-Key': crypto.randomUUID() } });
  return o.json.order_id as string;
}

describe('staff access (launch blocker placeholder)', () => {
  it('refuses every staff route unless STAFF_ACCESS_MODE=dev-open', async () => {
    const res = await handleRequest(new Request('http://localhost/staff/api/orders'), { ...env, STAFF_ACCESS_MODE: 'closed' }, { ai: createFakeAi() });
    expect(res.status).toBe(403);
    const page = await handleRequest(new Request('http://localhost/staff'), { ...env, STAFF_ACCESS_MODE: undefined }, { ai: createFakeAi() });
    expect(page.status).toBe(403);
  });

  it('refuses dev-open on any host other than localhost', async () => {
    const r = await call('GET', '/staff/api/orders', { table: null, host: 'order.example.gr' });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('staff_access_not_configured');
  });
});

describe('heartbeat', () => {
  it('only counts polls after Start shift (review finding 4)', async () => {
    await staff('PUT', '/staff/api/shop', { accepting: true });
    await staff('GET', '/staff/api/orders', undefined, false);
    expect((await call('GET', '/api/menu')).json.ordering_open).toBe(false);
    await staff('GET', '/staff/api/orders');
    expect((await call('GET', '/api/menu')).json.ordering_open).toBe(true);
  });

  it('writes the heartbeat at most every 10 s (review finding 8)', async () => {
    await staff('GET', '/staff/api/orders');
    const first = await env.DB.prepare('SELECT last_seen_at FROM shop_state').first('last_seen_at');
    advance(3);
    await staff('GET', '/staff/api/orders');
    expect(await env.DB.prepare('SELECT last_seen_at FROM shop_state').first('last_seen_at')).toBe(first);
    advance(8);
    await staff('GET', '/staff/api/orders');
    expect(await env.DB.prepare('SELECT last_seen_at FROM shop_state').first('last_seen_at')).not.toBe(first);
  });

  it('closes ordering 30 s after the last heartbeat', async () => {
    await openShop();
    advance(29);
    expect((await call('GET', '/api/menu')).json.ordering_open).toBe(true);
    advance(2);
    expect((await call('GET', '/api/menu')).json.ordering_open).toBe(false);
  });
});

describe('orders on the staff page', () => {
  it('polls changes since a time, with lines, notes and source', async () => {
    const id = await order();
    const r = await staff('GET', `/staff/api/orders?since=${encodeURIComponent('2026-12-01T17:00:00Z')}`);
    expect(r.json.orders).toHaveLength(1);
    expect(r.json.orders[0]).toMatchObject({ id, table: 7, status: 'sent', source: 'tap', total_cents: 450 });
    expect(r.json.orders[0].lines[0]).toMatchObject({ name: 'Μπανόφι', variant: 'Κομμάτι', qty: 1, note: 'ζεστό', unit_cents: 450 });
    const later = await staff('GET', `/staff/api/orders?since=${encodeURIComponent(r.json.now)}`);
    expect(later.json.orders).toHaveLength(1); // same second: included, never missed
    advance(11);
    expect((await staff('GET', `/staff/api/orders?since=${encodeURIComponent(clock.now.toISOString())}`)).json.orders).toHaveLength(0);
  });

  it('looks back 10 s before since, so an order saved just after a check is still fetched', async () => {
    const id = await order();
    // A check whose "now" was 3 s after the order's timestamp (the order was saved after the check ran).
    advance(3);
    const r = await staff('GET', `/staff/api/orders?since=${encodeURIComponent(clock.now.toISOString())}`);
    expect(r.json.orders.map((o: any) => o.id)).toEqual([id]);
  });

  it('first tap wins: a second accept or reject gets 409 already_handled', async () => {
    const id = await order();
    const [a, b] = await Promise.all([staff('POST', `/staff/api/orders/${id}/accept`), staff('POST', `/staff/api/orders/${id}/reject`, { reason: 'closing' })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const again = await staff('POST', `/staff/api/orders/${id}/accept`);
    expect(again.json.error.code).toBe('already_handled');
  });

  it('validates the reject reason', async () => {
    const id = await order();
    expect((await staff('POST', `/staff/api/orders/${id}/reject`, { reason: 'because' })).status).toBe(400);
  });

  it('done and cancel only apply to accepted orders', async () => {
    const id = await order();
    expect((await staff('POST', `/staff/api/orders/${id}/done`)).status).toBe(409);
    await staff('POST', `/staff/api/orders/${id}/accept`);
    expect((await staff('POST', `/staff/api/orders/${id}/done`)).json.status).toBe('done');
  });
});

describe('menu, tables, summary', () => {
  it('replaces the menu without deleting items that old orders use', async () => {
    await order();
    const r = await staff('PUT', '/staff/api/menu', {
      items: [{ id: 'cappuccino', name: 'Καπουτσίνο', category: 'coffee', variants: [{ id: 'cappuccino', name: 'Κανονικό', price_cents: 350 }] }],
    });
    expect(r.status).toBe(200);
    const menu = await call('GET', '/api/menu');
    const available = menu.json.items.filter((i: any) => i.available).map((i: any) => i.id);
    expect(available).toEqual(['cappuccino']);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM order_lines').first('n')).toBe(1);
  });

  it('rotates a table token: the old QR stops working', async () => {
    const r = await staff('POST', '/staff/api/tables/7/rotate');
    expect(r.json.qr_url).toMatch(/^http:\/\/localhost\/t\/7\?k=/);
    expect((await call('GET', '/api/menu')).status).toBe(401);
    const token = decodeURIComponent(r.json.qr_url.split('k=')[1]);
    expect((await call('GET', '/api/menu', { headers: { 'X-Table-Token': `7.${token}` } })).status).toBe(200);
  });

  it('summarises a day by status and source', async () => {
    const id = await order();
    advance(42);
    await staff('POST', `/staff/api/orders/${id}/accept`);
    const r = await staff('GET', '/staff/api/summary?date=2026-12-01');
    expect(r.json).toMatchObject({ by_status: { accepted: 1 }, by_source: { tap: 1 }, avg_seconds_to_accept: 42, time_zone: 'UTC' });
  });
});
