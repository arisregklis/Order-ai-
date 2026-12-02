import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { advance, ai, call, cron, openShop, seed, staff, voiceForm, webmOpus } from './helpers';

beforeEach(async () => {
  await seed();
  await openShop();
});

async function readyDraft(table = 7) {
  const r = await call('POST', '/api/drafts', { table, body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
  return r.json.draft_id as string;
}
const confirm = (draftId: string, key: string, table = 7) =>
  call('POST', '/api/orders', { table, body: { draft_id: draftId }, headers: { 'Idempotency-Key': key, 'X-Table-Token': `${table}.dev-token-${table}` } });

describe('POST /api/orders', () => {
  it('confirms once; a retry with the same key returns the same order', async () => {
    const d = await readyDraft();
    const a = await confirm(d, 'key-aaaaaaaaaaaaaaaa');
    expect(a.status).toBe(201);
    expect(a.json).toMatchObject({ status: 'sent', total_cents: 450 });
    expect(a.json.order_id).toMatch(/^o_[0-9a-f]{32}$/);
    const b = await confirm(d, 'key-aaaaaaaaaaaaaaaa');
    expect(b.status).toBe(200);
    expect(b.json.order_id).toBe(a.json.order_id);
    const other = await confirm(await readyDraft(), 'key-aaaaaaaaaaaaaaaa');
    expect(other.status).toBe(400);
    expect((await confirm(d, 'key-bbbbbbbbbbbbbbbb')).json.error.code).toBe('draft_closed');
  });

  it('refuses a draft with missing details (409 not_ready)', async () => {
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'freddo_espresso', qty: 1 }] } });
    const c = await confirm(r.json.draft_id, 'key-cccccccccccccccc');
    expect(c.status).toBe(409);
    expect(c.json.error.code).toBe('not_ready');
  });

  it('returns 409 changed with the updated draft when a price changed, then confirms at the new price', async () => {
    const d = await readyDraft();
    await env.DB.prepare(`UPDATE item_variants SET price_cents = 500 WHERE id = 'banoffee_slice'`).run();
    const c = await confirm(d, 'key-dddddddddddddddd');
    expect(c.status).toBe(409);
    expect(c.json.error.code).toBe('changed');
    expect(c.json.error.draft.total_cents).toBe(500);
    const ok = await confirm(d, 'key-eeeeeeeeeeeeeeee');
    expect(ok.status).toBe(201);
    expect(ok.json.total_cents).toBe(500);
  });

  it('enforces 3 waiting orders per table even for parallel confirms (review finding 3)', async () => {
    const drafts = [];
    for (let i = 0; i < 5; i++) drafts.push(await readyDraft());
    const results = await Promise.all(drafts.map((d, i) => confirm(d, `key-parallel-${i}-aaaaaaaa`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 429)).toHaveLength(2);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE table_id = 7`).first('n')).toBe(3);
    expect((await confirm(await readyDraft(2), 'key-table-two-aaaaaa', 2)).status).toBe(201);
  });

  it('records the source: tap vs voice (review finding 10)', async () => {
    await confirm(await readyDraft(), 'key-tap-aaaaaaaaaaaa');
    ai().parse = () => ({ ops: [{ op: 'add', item_id: 'banoffee', variant_id: 'banoffee_slice', qty: 1, options: [], note: null }], not_found: [] });
    const v = await call('POST', '/api/voice', { form: voiceForm(webmOpus(2)) });
    await confirm(v.json.draft_id, 'key-voice-aaaaaaaaaa');
    const rows = await env.DB.prepare('SELECT source FROM orders ORDER BY id').all();
    expect(rows.results.map((r: any) => r.source)).toEqual(['tap', 'voice']);
  });

  it('refuses confirm while the shop is offline, keeping the draft', async () => {
    const d = await readyDraft();
    advance(31); // no heartbeat for 31 s
    const c = await confirm(d, 'key-offline-aaaaaaaa');
    expect(c.status).toBe(503);
    await openShop();
    expect((await confirm(d, 'key-offline-bbbbbbbb')).status).toBe(201);
  });
});

describe('order status and cancel', () => {
  it('keeps telling the page to poll through unanswered and accepted, and stops at a final status (review finding 1)', async () => {
    const o = (await confirm(await readyDraft(), 'key-poll-aaaaaaaaaaa')).json.order_id;
    expect((await call('GET', `/api/orders/${o}`)).json).toMatchObject({ status: 'sent', poll_after_ms: 5000, final: false });
    advance(181);
    await cron();
    expect((await call('GET', `/api/orders/${o}`)).json).toMatchObject({ status: 'unanswered', poll_after_ms: 5000 });
    await staff('POST', `/staff/api/orders/${o}/accept`);
    expect((await call('GET', `/api/orders/${o}`)).json).toMatchObject({ status: 'accepted', poll_after_ms: 30000, final: false });
    await staff('POST', `/staff/api/orders/${o}/cancel`);
    expect((await call('GET', `/api/orders/${o}`)).json).toMatchObject({ status: 'cancelled', poll_after_ms: null, final: true });
  });

  it('lets the customer cancel until staff accept', async () => {
    const o1 = (await confirm(await readyDraft(), 'key-cancel-aaaaaaaaa')).json.order_id;
    expect((await call('POST', `/api/orders/${o1}/cancel`)).json.status).toBe('cancelled');
    const o2 = (await confirm(await readyDraft(), 'key-cancel-bbbbbbbbb')).json.order_id;
    await staff('POST', `/staff/api/orders/${o2}/accept`);
    const c = await call('POST', `/api/orders/${o2}/cancel`);
    expect(c.status).toBe(409);
    expect(c.json.error).toMatchObject({ code: 'already_handled', status: 'accepted' });
  });

  it('hides another table’s order', async () => {
    const o = (await confirm(await readyDraft(), 'key-hide-aaaaaaaaaaa')).json.order_id;
    expect((await call('GET', `/api/orders/${o}`, { table: 2 })).status).toBe(404);
  });

  it('shows a rejection reason', async () => {
    const o = (await confirm(await readyDraft(), 'key-reject-aaaaaaaaa')).json.order_id;
    await staff('POST', `/staff/api/orders/${o}/reject`, { reason: 'sold_out' });
    const r = await call('GET', `/api/orders/${o}`);
    expect(r.json.status).toBe('rejected');
    expect(r.json.message).toContain('εξαντλήθηκε');
  });
});
