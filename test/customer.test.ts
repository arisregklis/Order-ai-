import { beforeEach, describe, expect, it } from 'vitest';
import { call, openShop, seed } from './helpers';

beforeEach(seed);

describe('table token and shop state', () => {
  it('rejects a missing or wrong table token with 401 bad_table', async () => {
    expect((await call('GET', '/api/menu', { table: null })).json.error.code).toBe('bad_table');
    const r = await call('GET', '/api/menu', { headers: { 'X-Table-Token': '7.wrong' } });
    expect(r.status).toBe(401);
  });

  it('serves the menu with ordering_open', async () => {
    const r = await call('GET', '/api/menu');
    expect(r.status).toBe(200);
    expect(r.json.ordering_open).toBe(false);
    expect(r.json.items.map((i: any) => i.id)).toEqual(['banoffee', 'freddo_espresso']);
    await openShop();
    expect((await call('GET', '/api/menu')).json.ordering_open).toBe(true);
  });

  it('refuses new drafts while the shop is closed (503)', async () => {
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe('shop_closed');
  });

  it('serves the customer page only with a valid token', async () => {
    expect((await call('GET', '/t/7?k=dev-token-7', { table: null })).status).toBe(200);
    expect((await call('GET', '/t/7?k=nope', { table: null })).status).toBe(401);
  });

  it('tells the customer, before recording, where the voice goes and how long the text is kept', async () => {
    const page = (await call('GET', '/t/7?k=dev-token-7', { table: null })).json as string;
    expect(page).toContain('υπηρεσία τεχνητής νοημοσύνης');
    expect(page).toContain('διαγράφεται σε 30 ημέρες');
  });
});

describe('ordering by tapping', () => {
  beforeEach(openShop);

  it('creates a draft, asks one question at a time in the order lines were added, then is ready', async () => {
    let r = await call('POST', '/api/drafts', {
      body: { ops: [{ op: 'add', variant_id: 'freddo_espresso', qty: 2 }] },
    });
    expect(r.status).toBe(201);
    const id = r.json.draft_id;
    expect(id).toMatch(/^d_[0-9a-f]{32}$/);
    expect(r.json.transcript).toBeNull();
    expect(r.json.question).toMatchObject({ line_id: 'l1', field: 'option', option: 'sugar', text: 'Φρέντο εσπρέσο: πόση ζάχαρη;' });
    expect(r.json.ready_to_confirm).toBe(false);

    r = await call('POST', `/api/drafts/${id}/answer`, { body: { line_id: 'l1', option: 'sugar', value: 'σκέτο' } });
    expect(r.json.question).toBeNull();
    expect(r.json.ready_to_confirm).toBe(true);
    expect(r.json.total_cents).toBe(600);
    expect(r.json.confirm_text).toContain('2 × Φρέντο εσπρέσο');
  });

  it('lists the missing required choices on each line, and clears them once answered', async () => {
    let r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'freddo_espresso', qty: 1 }, { op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    expect(r.json.lines[0].missing).toEqual([{ field: 'option', option: 'sugar', label: expect.any(String) }]);
    expect(r.json.lines[1].missing).toEqual([]);
    r = await call('POST', `/api/drafts/${r.json.draft_id}/answer`, { body: { line_id: 'l1', option: 'sugar', value: 'σκέτο' } });
    expect(r.json.lines[0].missing).toEqual([]);
  });

  it('keeps numeric line order past l9 (review finding 5)', async () => {
    const ops = Array.from({ length: 11 }, () => ({ op: 'add', variant_id: 'banoffee_slice', qty: 1 }));
    const r = await call('POST', '/api/drafts', { body: { ops } });
    expect(r.json.lines.map((l: any) => l.line_id)).toEqual(['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10', 'l11']);
  });

  it('only allows add on create, and rejects invalid answers with 400', async () => {
    expect((await call('POST', '/api/drafts', { body: { ops: [{ op: 'remove', line_id: 'l1' }] } })).status).toBe(400);
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'freddo_espresso', qty: 1 }] } });
    const bad = await call('POST', `/api/drafts/${r.json.draft_id}/answer`, { body: { line_id: 'l1', option: 'sugar', value: 'πολύ' } });
    expect(bad.status).toBe(400);
  });

  it('edits with PATCH; line IDs are never reused', async () => {
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1, note: 'χωρίς κρέμα' }] } });
    const id = r.json.draft_id;
    const p = await call('PATCH', `/api/drafts/${id}`, {
      body: { ops: [{ op: 'set_qty', line_id: 'l1', qty: 3 }, { op: 'remove_note', line_id: 'l1' }, { op: 'add', variant_id: 'banoffee_whole', qty: 1 }, { op: 'remove', line_id: 'l1' }] },
    });
    expect(p.status).toBe(200);
    expect(p.json.lines).toHaveLength(1);
    expect(p.json.lines[0]).toMatchObject({ line_id: 'l2', variant_id: 'banoffee_whole' });
    const p2 = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    expect(p2.json.lines.map((l: any) => l.line_id)).toEqual(['l2', 'l3']);
  });

  it('caps a draft at 20 lines', async () => {
    const ops = Array.from({ length: 21 }, () => ({ op: 'add', variant_id: 'banoffee_slice', qty: 1 }));
    expect((await call('POST', '/api/drafts', { body: { ops } })).status).toBe(400);
  });

  it('cancels a draft; later edits get 409 draft_closed', async () => {
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    const id = r.json.draft_id;
    expect((await call('DELETE', `/api/drafts/${id}`)).json).toEqual({ draft_id: id, status: 'cancelled' });
    const p = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'set_qty', line_id: 'l1', qty: 2 }] } });
    expect(p.status).toBe(409);
    expect(p.json.error.code).toBe('draft_closed');
  });

  it('hides another table’s draft (404)', async () => {
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    const other = await call('PATCH', `/api/drafts/${r.json.draft_id}`, { table: 2, body: { ops: [{ op: 'set_qty', line_id: 'l1', qty: 2 }] } });
    expect(other.status).toBe(404);
  });

  it('refuses adding a sold-out item with 409 changed', async () => {
    await call('PATCH', '/staff/api/items/banoffee', { table: null, body: { available: false } });
    const r = await call('POST', '/api/drafts', { body: { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] } });
    expect(r.status).toBe(409);
  });

  it('rate-limits draft creation at 10 per minute per table', async () => {
    const body = { ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] };
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/drafts', { body })).status).toBe(201);
    const r = await call('POST', '/api/drafts', { body });
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe('rate_limited');
    expect((await call('POST', '/api/drafts', { body, table: 2 })).status).toBe(201);
  });
});
