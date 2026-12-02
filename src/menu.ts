import { parseJson } from './util';

export interface Variant {
  id: string;
  name: string;
  price_cents: number;
  is_default: boolean;
  /** false = no longer on the menu; kept only so old drafts and orders still resolve. */
  listed: boolean;
}
export interface Option {
  name: string;
  label: string;
  question: string;
  values: string[];
  /** Surcharge in cents per value; values not listed cost nothing. */
  prices: Record<string, number>;
  required: boolean;
  /** true = several values may be chosen; the line stores them as an array. */
  multi: boolean;
}
export interface MenuItem {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  aliases: string[];
  /** Orderable now: on the menu and not switched to sold out. */
  available: boolean;
  listed: boolean;
  variants: Variant[];
  options: Option[];
}
export interface Menu {
  items: MenuItem[];
  byId: Map<string, MenuItem>;
  variantById: Map<string, { item: MenuItem; variant: Variant }>;
}

/** A line's chosen value(s) for one option: a string for single choice, an array for multi. */
export type OptionValue = string | string[];

export function optionValues(v: OptionValue | undefined | null): string[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

export async function loadMenu(db: D1Database): Promise<Menu> {
  const [items, variants, options] = await db.batch([
    db.prepare('SELECT id, name_el, category, description, aliases, available, listed FROM items ORDER BY sort_order, id'),
    db.prepare('SELECT id, item_id, name_el, price_cents, is_default, listed FROM item_variants ORDER BY sort_order, id'),
    db.prepare('SELECT item_id, name, label_el, question_el, values_json, prices_json, required, multi FROM item_options ORDER BY item_id, sort_order, name'),
  ]);
  const byId = new Map<string, MenuItem>();
  const list: MenuItem[] = [];
  for (const r of items.results as Record<string, unknown>[]) {
    const listed = r.listed !== 0;
    const it: MenuItem = {
      id: String(r.id),
      name: String(r.name_el),
      category: (r.category as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      aliases: parseJson<string[]>(r.aliases as string, []).filter((a) => typeof a === 'string'),
      available: r.available === 1 && listed,
      listed,
      variants: [],
      options: [],
    };
    byId.set(it.id, it);
    list.push(it);
  }
  const variantById = new Map<string, { item: MenuItem; variant: Variant }>();
  for (const r of variants.results as Record<string, unknown>[]) {
    const it = byId.get(String(r.item_id));
    if (!it) continue;
    const v: Variant = { id: String(r.id), name: String(r.name_el), price_cents: Number(r.price_cents), is_default: r.is_default === 1, listed: r.listed !== 0 };
    if (v.listed) it.variants.push(v);
    variantById.set(v.id, { item: it, variant: v });
  }
  for (const r of options.results as Record<string, unknown>[]) {
    const it = byId.get(String(r.item_id));
    if (!it) continue;
    const prices = parseJson<Record<string, unknown>>(r.prices_json as string, {});
    it.options.push({
      name: String(r.name),
      label: (r.label_el as string | null) ?? String(r.name),
      question: String(r.question_el),
      values: parseJson<string[]>(r.values_json as string, []).filter((x) => typeof x === 'string'),
      prices: Object.fromEntries(Object.entries(prices).filter(([, c]) => typeof c === 'number' && Number.isInteger(c) && c > 0)) as Record<string, number>,
      required: r.required === 1,
      multi: r.multi === 1,
    });
  }
  return { items: list, byId, variantById };
}

/** Sum of the surcharges of the chosen option values, per unit. Unknown values cost nothing. */
export function optionsCents(item: MenuItem | undefined, options: Record<string, OptionValue>): number {
  if (!item) return 0;
  let sum = 0;
  for (const o of item.options) for (const v of optionValues(options[o.name])) sum += o.prices[v] ?? 0;
  return sum;
}

/** Unit price of a line: variant price plus option surcharges; null while no variant is chosen. */
export function unitCents(menu: Menu, line: { item_id: string; variant_id: string | null; options: Record<string, OptionValue> }): number | null {
  const v = line.variant_id ? menu.variantById.get(line.variant_id) : undefined;
  if (!v) return null;
  return v.variant.price_cents + optionsCents(menu.byId.get(line.item_id), line.options);
}

/** Public menu (6.2). Items no longer on the menu are hidden; sold-out items are shown as unavailable. */
export function publicMenu(menu: Menu) {
  const items = menu.items
    .filter((it) => it.listed && it.variants.length > 0)
    .map((it) => ({
      id: it.id,
      name: it.name,
      category: it.category,
      ...(it.description ? { description: it.description } : {}),
      available: it.available,
      variants: it.variants.map((v) => ({ id: v.id, name: v.name, price_cents: v.price_cents, ...(v.is_default ? { default: true } : {}) })),
      options: it.options.map((o) => ({
        name: o.name,
        label: o.label,
        question: o.question,
        values: o.values,
        prices: o.prices,
        required: o.required,
        multi: o.multi,
      })),
    }));
  const categories: string[] = [];
  for (const it of items) if (it.category && !categories.includes(it.category)) categories.push(it.category);
  return { categories, items };
}

/**
 * Hints for the transcriber (gpt-transcribe keywords[], or the Gemini instruction). The words a
 * Greek transcriber gets wrong come first: names written in Latin letters ("Freddo Espresso"),
 * then the voice aliases, then the Greek names. At most 200 entries of at most 40 characters.
 * Characters the OpenAI API rejects (<, >, CR, LF) are removed.
 */
export function transcriptionKeywords(menu: Menu): string[] {
  const set = new Set<string>();
  const add = (w: string) => {
    const k = w.replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
    if (k && k.length <= 40 && !set.has(k.toLowerCase())) set.add(k.toLowerCase());
  };
  const live = menu.items.filter((it) => it.available);
  const latin = (s: string) => /[a-z]/i.test(s);
  for (const it of live) if (latin(it.name)) add(it.name);
  for (const it of live) for (const a of it.aliases) add(a);
  for (const it of live) add(it.name);
  return [...set].slice(0, 200);
}
