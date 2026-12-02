import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { convertMenu, menuStatements, type SourceMenu } from '../src/menu-import';
import source from '../seed/menu-source.json';
import { ai, call, openShop, seed, staff, voiceForm, webmOpus } from './helpers';

const result = convertMenu(source as SourceMenu);

async function loadRealMenu() {
  await env.DB.batch(menuStatements(result).map((s) => env.DB.prepare(s.sql).bind(...s.args)));
}

const item = (id: string) => result.items.find((i) => i.id === id)!;
const variants = (id: string) => result.variants.filter((v) => v.item_id === id);
const option = (itemId: string, name: string) => result.options.find((o) => o.item_id === itemId && o.name === name)!;

describe('converting the café export', () => {
  it('keeps category order, trims names and drops image links', () => {
    const cats = [...new Set(result.items.map((i) => i.category))];
    expect(cats).toEqual(['Καφέδες', 'Ροφήματα', 'Φυσικοί χυμοί & Ροφήματα', 'Σάντουιτς & Σνακ', 'Κρουασάν & Γλυκά', 'Σνακ Υγιεινά', 'Gia giamas', 'Γρανίτες', 'Αναψυκτικά', 'Παγωτό soft', 'Ποτα', 'Βαφλα']);
    expect(result.items).toHaveLength(146);
    expect(JSON.stringify(source)).not.toContain('imageURL');
    for (const i of result.items) expect(i.name_el).toBe(i.name_el.trim());
  });

  it('uses the eat-in price when there is one, otherwise takeaway, and reports the difference', () => {
    expect(variants('kroyasini_vienneziko')).toEqual([expect.objectContaining({ price_cents: 220, is_default: 1 })]);
    expect(variants('vasi_vaflas')[0].price_cents).toBe(250); // takeaway only
    expect(result.warnings.some((w) => w.includes('Κρουασινι βιεννέζικο') && w.includes('€2.20') && w.includes('€0.70'))).toBe(true);
  });

  it('turns an optionPrices variation group into variants priced by the variation', () => {
    expect(variants('espresso').map((v) => [v.name_el, v.price_cents])).toEqual([
      ['Μονός', 150],
      ['Διπλός', 200],
      ['Τετραπλος', 300],
    ]);
    expect(result.options.some((o) => o.item_id === 'espresso' && o.label_el === 'Επιλογή')).toBe(false);
  });

  it('keeps priced values as surcharges, multiple groups as multi-select, mandatory groups as required', () => {
    expect(option('espresso', 'sweetener')).toMatchObject({ prices: { Μέλι: 30 }, required: 0, multi: 0 });
    expect(option('espresso', 'extras')).toMatchObject({ values: ['Ντεκαφ', 'Λούγκο'], prices: { Ντεκαφ: 50 }, multi: 1 });
    expect(option('granita', 'flavor')).toMatchObject({ multi: 1, required: 0 });
    expect(option('nes_frappe', 'temperature')).toMatchObject({ values: ['Φραπέ', 'Νεσκαφέ'], required: 1, multi: 0 });
  });

  it('gives items Greek and Latin voice names without flooding the transcriber', () => {
    expect(item('freddo_espresso').aliases).toEqual(expect.arrayContaining(['φρέντο εσπρέσο', 'freddo espresso']));
    expect(item('fanta_portokali').aliases).toContain('φάντα πορτοκάλι');
    for (const i of result.items) expect(i.aliases.length).toBeLessThanOrEqual(8);
  });
});

describe('ordering from the imported menu', () => {
  beforeEach(async () => {
    await seed();
    await loadRealMenu();
    await openShop();
  });

  const tap = (ops: unknown[]) => call('POST', '/api/drafts', { body: { ops } });

  it('serves categories in menu order and only the new menu', async () => {
    const r = await call('GET', '/api/menu');
    expect(r.json.categories[0]).toBe('Καφέδες');
    expect(r.json.items).toHaveLength(146);
    expect(r.json.items.some((i: any) => i.id === 'banoffee')).toBe(false); // the sample menu is unlisted
    const espresso = r.json.items.find((i: any) => i.id === 'espresso');
    expect(espresso.options.find((o: any) => o.name === 'extras')).toMatchObject({ multi: true, prices: { Ντεκαφ: 50 } });
  });

  it('adds surcharges to the line, the total, the confirm text and the order lines', async () => {
    const r = await tap([{ op: 'add', variant_id: 'espresso_diplos', qty: 2, options: { sweetener: 'Μέλι', extras: ['Ντεκαφ', 'Λούγκο'] } }]);
    expect(r.status).toBe(201);
    expect(r.json.lines[0]).toMatchObject({ unit_cents: 280, options_cents: 80, options: { sweetener: 'Μέλι', extras: ['Ντεκαφ', 'Λούγκο'] } });
    expect(r.json.total_cents).toBe(560);
    expect(r.json.confirm_text).toContain('μέλι +0,30 €');
    expect(r.json.confirm_text).toContain('5,60');

    const o = await call('POST', '/api/orders', { body: { draft_id: r.json.draft_id }, headers: { 'Idempotency-Key': 'k'.repeat(20) } });
    expect(o.status).toBe(201);
    expect(o.json.total_cents).toBe(560);
    const line = await env.DB.prepare('SELECT unit_cents, options_cents, options_json FROM order_lines').first<any>();
    expect(line).toMatchObject({ unit_cents: 280, options_cents: 80 });
    expect(JSON.parse(line.options_json)).toEqual([
      { option: 'sweetener', label: 'Γλυκαντικό', value: 'Μέλι', price_cents: 30 },
      { option: 'extras', label: 'Επιπλέον επιλογές', value: 'Ντεκαφ', price_cents: 50 },
      { option: 'extras', label: 'Επιπλέον επιλογές', value: 'Λούγκο', price_cents: 0 },
    ]);
    const polled = await staff('GET', '/staff/api/orders');
    expect(polled.json.orders[0].lines[0].options).toContainEqual({ label: 'Γλυκαντικό', value: 'Μέλι', price_cents: 30 });
  });

  it('refuses a surcharge change between showing and confirming (409 with the new price)', async () => {
    const r = await tap([{ op: 'add', variant_id: 'espresso_monos', qty: 1, options: { sweetener: 'Μέλι' } }]);
    expect(r.json.lines[0].unit_cents).toBe(180);
    await env.DB.prepare(`UPDATE item_options SET prices_json = '{"Μέλι":40}' WHERE item_id = 'espresso' AND name = 'sweetener'`).run();
    const o = await call('POST', '/api/orders', { body: { draft_id: r.json.draft_id }, headers: { 'Idempotency-Key': 'm'.repeat(20) } });
    expect(o.status).toBe(409);
    expect(o.json.error.draft.lines[0].unit_cents).toBe(190);
  });

  it('edits multi-select options by PATCH: replace, clear, reject unknown values', async () => {
    const r = await tap([{ op: 'add', variant_id: 'granita', qty: 1 }]);
    const id = r.json.draft_id;
    let p = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'set_option', line_id: 'l1', option: 'flavor', value: ['Φράουλα', 'Λεμόνι', 'Φράουλα'] }] } });
    expect(p.json.lines[0].options.flavor).toEqual(['Λεμόνι', 'Φράουλα']); // menu order, no duplicates
    p = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'set_option', line_id: 'l1', option: 'flavor', value: [] }] } });
    expect(p.json.lines[0].options).toEqual({});
    p = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'set_option', line_id: 'l1', option: 'flavor', value: ['Μπανάνα'] }] } });
    expect(p.status).toBe(400);
    p = await call('PATCH', `/api/drafts/${id}`, { body: { ops: [{ op: 'set_option', line_id: 'l1', option: 'sweetener', value: 'Μέλι' }] } });
    expect(p.status).toBe(400); // not an option of this item
  });

  it('asks only mandatory groups; a required multi-select is answered with a list', async () => {
    let r = await tap([{ op: 'add', variant_id: 'nes_frappe', qty: 1 }]);
    expect(r.json.question).toMatchObject({ option: 'temperature', text: 'Nes / Frappe: φραπέ ή νεσκαφέ;' });
    r = await call('POST', `/api/drafts/${r.json.draft_id}/answer`, { body: { line_id: 'l1', option: 'temperature', value: 'Φραπέ' } });
    expect(r.json.question).toBeNull(); // sweetness, milk, extras… are optional and never asked
    expect(r.json.ready_to_confirm).toBe(true);

    await env.DB.prepare(`UPDATE item_options SET required = 1 WHERE item_id = 'granita' AND name = 'flavor'`).run();
    r = await tap([{ op: 'add', variant_id: 'granita', qty: 1 }]);
    expect(r.json.question).toMatchObject({ option: 'flavor', multi: true });
    r = await call('POST', `/api/drafts/${r.json.draft_id}/answer`, { body: { line_id: 'l1', option: 'flavor', value: ['Μάνγκο', 'Πεπόνι'] } });
    expect(r.json.lines[0].options.flavor).toEqual(['Πεπόνι', 'Μάνγκο']);
    expect(r.json.ready_to_confirm).toBe(true);
  });

  it('shows surcharges in the question choices', async () => {
    await env.DB.prepare(`UPDATE item_options SET required = 1 WHERE item_id = 'espresso' AND name = 'sweetener'`).run();
    const r = await tap([{ op: 'add', variant_id: 'espresso_monos', qty: 1 }]);
    expect(r.json.question.choices).toContainEqual({ label: 'Μέλι +€0,30', value: 'Μέλι', price_cents: 30 });
  });

  it('fills a mandatory group that has a single value without asking', async () => {
    const r = await tap([{ op: 'add', variant_id: 'lemonada', qty: 1 }]);
    expect(r.json.lines[0].options).toEqual({ soda: 'Σόδα' });
    expect(r.json.question).toBeNull();
  });

  it('voice: several values of a multi-select option become a list; invalid ones are dropped', async () => {
    ai().parse = () => ({
      ops: [
        {
          op: 'add',
          item_id: 'granita',
          variant_id: null,
          qty: 1,
          options: [
            { name: 'flavor', value: 'Φράουλα' },
            { name: 'flavor', value: 'Λεμόνι' },
            { name: 'flavor', value: 'Κόλα' },
          ],
          note: null,
        },
        { op: 'add', item_id: 'espresso', variant_id: 'espresso_diplos', qty: 1, options: [{ name: 'extras', value: 'Ντεκαφ' }], note: null },
      ],
      not_found: [],
    });
    const r = await call('POST', '/api/voice', { form: voiceForm(webmOpus(3)) });
    expect(r.status).toBe(200);
    expect(r.json.lines[0]).toMatchObject({ item_id: 'granita', variant_id: 'granita', options: { flavor: ['Λεμόνι', 'Φράουλα'] }, unit_cents: 250 });
    expect(r.json.lines[1]).toMatchObject({ options: { extras: ['Ντεκαφ'] }, unit_cents: 250 });

    ai().parse = () => ({ ops: [{ op: 'set_option', line_id: 'l1', options: [{ name: 'flavor', value: 'Μάνγκο' }] }], not_found: [] });
    const again = await call('POST', '/api/voice', { form: voiceForm(webmOpus(3), r.json.draft_id) });
    expect(again.json.lines[0].options.flavor).toEqual(['Μάνγκο']); // set_option replaces the list
  });
});
