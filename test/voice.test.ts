import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { ai, call, openShop, seed, voiceForm, webmOpus } from './helpers';

beforeEach(async () => {
  await seed();
  await openShop();
});

const voice = (seconds = 3, draftId?: string, table?: number) => call('POST', '/api/voice', { form: voiceForm(webmOpus(seconds), draftId), table });

describe('POST /api/voice', () => {
  it('turns speech into a draft and asks the server-written question', async () => {
    const r = await voice();
    expect(r.status).toBe(200);
    expect(r.json.transcript).toBe('Θέλω ένα banoffee');
    expect(r.json.lines[0]).toMatchObject({ line_id: 'l1', item_id: 'banoffee', variant_id: null, qty: 1 });
    expect(r.json.question).toMatchObject({
      line_id: 'l1',
      field: 'variant',
      text: 'Μπανόφι: κομμάτι ή ολόκληρο;',
      choices: [
        { label: 'Κομμάτι €4,50', variant_id: 'banoffee_slice' },
        { label: 'Ολόκληρο €32,00', variant_id: 'banoffee_whole' },
      ],
    });
  });

  it('merges a second recording by line_id: corrections and removals hit the right line (review finding 9)', async () => {
    ai().parse = () => ({
      ops: [
        { op: 'add', item_id: 'banoffee', variant_id: 'banoffee_slice', qty: 1, options: [], note: null },
        { op: 'add', item_id: 'freddo_espresso', variant_id: null, qty: 1, options: [{ name: 'sugar', value: 'μέτριο' }], note: null },
      ],
      not_found: [],
    });
    const first = await voice();
    expect(first.json.ready_to_confirm).toBe(true);
    let seenDraft: any[] = [];
    ai().parse = (_t, draft) => {
      seenDraft = draft as any[];
      return { ops: [{ op: 'set_qty', line_id: 'l2', qty: 2 }, { op: 'remove', line_id: 'l1' }], not_found: [] };
    };
    const second = await voice(3, first.json.draft_id);
    expect(seenDraft.map((l) => l.line_id)).toEqual(['l1', 'l2']);
    expect(second.json.lines).toHaveLength(1);
    expect(second.json.lines[0]).toMatchObject({ line_id: 'l2', item_id: 'freddo_espresso', qty: 2, options: { sugar: 'μέτριο' } });
  });

  it('drops invented items and IDs, cleans notes and ignores model-written prices', async () => {
    ai().parse = () => ({
      ops: [
        { op: 'add', item_id: 'pizza', variant_id: null, qty: 1, options: [], note: null },
        { op: 'add', item_id: 'banoffee', variant_id: 'freddo_espresso', qty: 99, options: [], note: '<script>x</script>\n' + 'a'.repeat(200), price_cents: 1 },
        { op: 'set_qty', line_id: 'l99', qty: 5 },
      ],
      not_found: ['πίτσα'],
    });
    const r = await voice();
    expect(r.json.lines).toHaveLength(1);
    const l = r.json.lines[0];
    expect(l).toMatchObject({ item_id: 'banoffee', variant_id: null, qty: 1 });
    expect(l.note.length).toBe(80);
    expect(l.note).not.toContain('\n');
    expect(r.json.not_found).toEqual(['πίτσα', 'pizza']);
  });

  it('returns 422 when nothing on the menu was understood, and creates no draft', async () => {
    ai().parse = () => ({ ops: [], not_found: ['πίτσα μαργαρίτα'] });
    const r = await voice();
    expect(r.status).toBe(422);
    expect(r.json.error.not_found).toEqual(['πίτσα μαργαρίτα']);
    expect(r.json.error.heard).toBe('Θέλω ένα banoffee'); // shown back to the customer
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts').first<{ n: number }>())!.n).toBe(0);
  });

  it('puts sold-out items in unavailable instead of the draft', async () => {
    await call('PATCH', '/staff/api/items/banoffee', { table: null, body: { available: false } });
    const r = await voice();
    expect(r.status).toBe(422);
    expect(r.json.error.unavailable).toEqual(['Μπανόφι']);
  });

  it('measures length on the server: over 21 s → 413, unreadable → 400, and no AI call', async () => {
    expect((await voice(22)).status).toBe(413);
    const junk = new FormData();
    junk.append('audio', new Blob([new Uint8Array(1000)]), 'x');
    expect((await call('POST', '/api/voice', { form: junk })).status).toBe(400);
    expect(ai().transcribeCalls).toBe(0);
  });

  it('refuses files over 512 KB with 413', async () => {
    const r = await call('POST', '/api/voice', { form: voiceForm(webmOpus(2, { pad: 600 * 1024 / 100 })) });
    expect(r.status).toBe(413);
  });

  it('counts the daily cap only for audio that passed the checks (review finding 2)', async () => {
    await voice(25);
    await voice(25);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'voice:all:%'`).first('n')).toBe(0);
    await voice(2);
    expect(await env.DB.prepare(`SELECT count FROM rate_limits WHERE key LIKE 'voice:all:%'`).first('count')).toBe(1);
  });

  it('stops at the shop-wide daily cap with 429 daily_limit', async () => {
    await env.DB.prepare(`INSERT INTO rate_limits (key, count, expires_at) VALUES ('voice:all:d:2026-12-01T00:00:00Z', 300, '2026-12-02T00:00:00Z')`).run();
    const r = await voice();
    expect(r.status).toBe(429);
    expect(r.json.error.code).toBe('daily_limit');
    expect(ai().transcribeCalls).toBe(0);
  });

  it('limits each table to 6 voice calls per minute', async () => {
    for (let i = 0; i < 6; i++) await voice();
    expect((await voice()).json.error.code).toBe('rate_limited');
  });

  it('retries the AI once, then answers 502 ai_failed', async () => {
    ai().failTranscribe = 1;
    expect((await voice()).status).toBe(200);
    ai().failTranscribe = 2;
    const r = await voice();
    expect(r.status).toBe(502);
    expect(r.json.error.code).toBe('ai_failed');
  });

  it('refuses voice while the shop is closed', async () => {
    await call('PUT', '/staff/api/shop', { table: null, body: { accepting: false } });
    expect((await voice()).status).toBe(503);
  });
});
