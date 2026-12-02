/**
 * Converts the café's POS menu export (categories → dishes → optionGroups) into this app's
 * menu tables. Pure functions, no Node or Worker APIs, so the npm script and the tests share it.
 *
 * Rules (owner to confirm, see the warnings this produces):
 *  - Table orders are eat-in: a price uses `eatIn` when present, otherwise `takeAway`.
 *  - `type: "variation"` groups become variants. For `pricingDisplayType: "optionPrices"` the
 *    variant price is the variation's price; otherwise it is the base price plus the variation's.
 *  - Other groups become options. `single` = pick one, `multiple` = pick several.
 *    Priced values are surcharges added to the line. `isMandatory` = required (asked).
 *  - Prices are copied as given. Nothing is corrected; suspicious values become warnings.
 */

export interface SourcePricing {
  eatIn?: number;
  takeAway?: number;
}
export interface SourceOptionItem {
  name: string;
  pricing?: SourcePricing;
}
export interface SourceOptionGroup {
  name: string;
  type: string;
  isMandatory?: boolean;
  items: SourceOptionItem[];
}
export interface SourceDish {
  name: string;
  description?: string;
  uniqueId?: string;
  pricing?: SourcePricing;
  pricingDisplayType?: string;
  optionGroups?: SourceOptionGroup[];
  vatCategory?: string;
}
export interface SourceMenu {
  categories: { name: string; dishes: SourceDish[] }[];
}

export interface ItemRow {
  id: string;
  name_el: string;
  category: string;
  description: string | null;
  aliases: string[];
  sort_order: number;
}
export interface VariantRow {
  id: string;
  item_id: string;
  name_el: string;
  price_cents: number;
  is_default: 0 | 1;
  sort_order: number;
}
export interface OptionRow {
  item_id: string;
  name: string;
  label_el: string;
  question_el: string;
  values: string[];
  prices: Record<string, number>;
  required: 0 | 1;
  multi: 0 | 1;
  sort_order: number;
}
export interface ImportResult {
  items: ItemRow[];
  variants: VariantRow[];
  options: OptionRow[];
  warnings: string[];
}

// ---------- text helpers ----------

export function clean(s: string | undefined | null): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function plain(s: string): string {
  return clean(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const GREEK: Record<string, string> = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p',
  ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};

/** Latin slug for IDs: Greek transliterated, everything else to "_". */
export function slug(s: string): string {
  const t = Array.from(plain(s), (c) => GREEK[c] ?? c).join('');
  return t.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'x';
}

/** Option group keys used in options maps, the API and the model contract. */
const GROUP_KEYS: Record<string, string> = {
  επιλογη: 'choice', επιλογες: 'choices', γλυκυτητα: 'sweetness', γλυκαντικο: 'sweetener', γαλα: 'milk',
  'επιπλεον επιλογες': 'extras', σκονη: 'powder', σιροπι: 'syrup', παγος: 'ice', θερμοκρασια: 'temperature',
  γεμιση: 'filling', σοδα: 'soda', γευσεις: 'flavor', κυπελακι: 'serving', διαφορα: 'extras', πραλινες: 'praline',
  μπισκοτο: 'biscuit', φρουτα: 'fruit', παγωτο: 'ice_cream', 'αλλη επιλογη': 'other', ροδακινο: 'peach', λεμονι: 'lemon',
};

// Voice aliases: how customers say or a transcriber writes these items. Keys are plain() names.
const ALIASES: Record<string, string[]> = {
  espresso: ['εσπρέσο', 'εσπρεσάκι', 'espresso'],
  macchiato: ['μακιάτο', 'εσπρέσο μακιάτο', 'macchiato'],
  americano: ['αμερικάνο', 'americano'],
  latte: ['λάτε', 'λάτε καφέ', 'latte'],
  cappuccino: ['καπουτσίνο', 'cappuccino'],
  'freddo cappuccino': ['φρέντο καπουτσίνο', 'freddo cappuccino', 'φρέντο καπ'],
  'freddo espresso': ['φρέντο εσπρέσο', 'φρέντο', 'freddo espresso', 'freddo'],
  'nes / frappe': ['φραπέ', 'frappe', 'νεσκαφέ', 'νες', 'nescafe', 'στιγμιαίος'],
  'καφες φιλτρου': ['καφές φίλτρου', 'φίλτρου', 'filter coffee', 'γαλλικός'],
  'ελληνικος καφες': ['ελληνικός', 'ελληνικό', 'greek coffee'],
  φρεντοτσινο: ['φρεντοτσίνο', 'freddoccino'],
  μοκατσινο: ['μοκατσίνο', 'mochaccino'],
  'σοκολατα κλασικη': ['σοκολάτα', 'ζεστή σοκολάτα', 'κρύα σοκολάτα', 'παγωμένη σοκολάτα'],
  'σοκολατα oreo': ['σοκολάτα όρεο'],
  'σοκολατα banana': ['σοκολάτα μπανάνα'],
  'σοκολατα lotus': ['σοκολάτα λότους'],
  'σοκολατα bueno': ['σοκολάτα μπουένο'],
  'ice tea': ['άις τι', 'αϊς τι', 'παγωμένο τσάι'],
  'ενεργειακα τσαι': ['τσάι'],
  χαμομηλι: ['χαμομήλι'],
  'μπυρα μικρο': ['μικρή μπύρα', 'μπύρα μικρή'],
  'μπυρα μεγαλο': ['μεγάλη μπύρα', 'μπύρα μεγάλη'],
  ουισκι: ['ουίσκι', 'whisky'],
  βοτκα: ['βότκα', 'vodka'],
  gin: ['τζιν'],
  'βαση βαφλας': ['βάφλα', 'waffle'],
  γρανιτα: ['γρανίτα'],
  'coca cola': ['κόκα κόλα', 'κοκακόλα', 'coca cola'],
  'coca cola zero': ['κόκα κόλα ζίρο', 'coca cola zero', 'κόλα ζίρο'],
  'red bull': ['ρεντ μπουλ'],
  'red bull zero': ['ρεντ μπουλ ζίρο'],
  sprite: ['σπράιτ'],
  focaccia: ['φοκάτσια'],
  'focaccia κοτοπουλο': ['φοκάτσια κοτόπουλο'],
  'panini κοτοπουλο πανε': ['πανίνι κοτόπουλο'],
  'muffin καραμελα': ['μάφιν καραμέλα'],
  'muffin σοκολατα': ['μάφιν σοκολάτα'],
  'soft cookie βανιλια': ['κουλουράκι βανίλια', 'cookie βανίλια'],
  'soft cookie σοκολατα': ['cookie σοκολάτα'],
  'cinnamon roll lotus': ['σινάμον ρολ λότους'],
  'cinnamon roll slavic': ['σινάμον ρολ'],
  'νερο 0,5': ['νερό', 'μπουκάλι νερό'],
  'λουκανικοπιτα': ['λουκανικόπιτα'],
  'κερασαδα': ['κερασάδα'],
  'μανταριναδα': ['μανταρινάδα'],
  'ροδακιναδα': ['ροδακινάδα'],
  'λεμοναδα': ['λεμονάδα'],
  'ροδοπακι': ['ροδοπάκι'],
  'κρουασινι βιεννεζικο': ['κρουασίνι βιεννέζικο'],
  'κρουασινι τυρι': ['κρουασίνι τυρί'],
};

/** Words that sound alike across Latin brand names and Greek speech. */
const LATIN_TO_GREEK: [RegExp, string][] = [
  [/\bfanta\b/g, 'φάντα'], [/\bschweppes\b/g, 'σουέπς'], [/\bmonster\b/g, 'μόνστερ'], [/\bhell\b/g, 'χελ'],
  [/\bfrulite\b/g, 'φρουλάιτ'], [/\bamita\b/g, 'αμίτα'], [/\bfuse tea\b/g, 'φιουζ τι'], [/\bcorona\b/g, 'κορόνα'],
  [/\bfix\b/g, 'φιξ'], [/\bmilkshake\b/g, 'μιλκσέικ'], [/\blemonodasos\b/g, 'λεμονοδάσος'], [/\boreo\b/g, 'όρεο'],
  [/\blotus\b/g, 'λότους'], [/\bbueno\b/g, 'μπουένο'], [/\bbanoffee\b/g, 'μπανόφι'], [/\bvanilla\b/g, 'βανίλια'],
  [/\bcaramel\b/g, 'καραμέλα'], [/\bpink lemonade\b/g, 'ροζ λεμονάδα'], [/\bzero\b/g, 'ζίρο'],
];

function aliasesFor(name: string, category: string): string[] {
  const key = plain(name);
  const out = new Set<string>([clean(name).toLowerCase(), ...(ALIASES[key] ?? [])]);
  let greek = clean(name).toLowerCase();
  for (const [re, g] of LATIN_TO_GREEK) greek = greek.replace(re, g);
  if (greek !== clean(name).toLowerCase()) out.add(greek);
  if (plain(category) === 'παγωτο soft') out.add(`παγωτό ${clean(name).toLowerCase()}`);
  return [...out].slice(0, 8);
}

function priceOf(p: SourcePricing | undefined): number | null {
  if (!p) return null;
  if (typeof p.eatIn === 'number') return p.eatIn;
  if (typeof p.takeAway === 'number') return p.takeAway;
  return null;
}

const euro = (c: number) => `€${(c / 100).toFixed(2)}`;

// ---------- conversion ----------

export function convertMenu(src: SourceMenu): ImportResult {
  const items: ItemRow[] = [];
  const variants: VariantRow[] = [];
  const options: OptionRow[] = [];
  const warnings: string[] = [];
  const usedIds = new Set<string>();
  const seenNames = new Map<string, string>();
  let order = 0;

  for (const cat of src.categories ?? []) {
    const category = clean(cat.name);
    for (const dish of cat.dishes ?? []) {
      const name = clean(dish.name);
      const where = `${category} › ${name}`;
      if (!name) {
        warnings.push(`${category}: a dish has no name; skipped.`);
        continue;
      }
      let id = slug(name);
      for (let n = 2; usedIds.has(id); n++) id = `${slug(name)}_${n}`;
      usedIds.add(id);
      const prev = seenNames.get(plain(name));
      if (prev !== undefined) {
        warnings.push(`Duplicate dish name "${name}": ${prev} and ${category} › ${id}; both imported. Voice cannot tell them apart.`);
      }
      seenNames.set(plain(name), `${category} › ${id}`);

      const base = priceOf(dish.pricing);
      const p = dish.pricing ?? {};
      if (typeof p.eatIn === 'number' && typeof p.takeAway === 'number' && p.eatIn !== p.takeAway) {
        warnings.push(`${where}: eat-in ${euro(p.eatIn)} differs from takeaway ${euro(p.takeAway)}${p.eatIn < p.takeAway ? ' (eat-in is cheaper)' : ''}; using eat-in.`);
      }
      const optionPrices = dish.pricingDisplayType === 'optionPrices';
      if (base === null && !optionPrices) {
        warnings.push(`${where}: no price; skipped.`);
        usedIds.delete(id);
        continue;
      }
      if (base !== null && base % 10 !== 0) warnings.push(`${where}: unusual price ${euro(base)}.`);
      if (dish.vatCategory === 'alcoholicDrink' || plain(category) === 'ποτα') {
        warnings.push(`${where}: alcoholic drink; the app has no age check (VAT category in the export: ${dish.vatCategory ?? 'none'}).`);
      }

      const groups = (dish.optionGroups ?? []).map((g) => ({ ...g, label: clean(g.name), values: (g.items ?? []).map((i) => ({ name: clean(i.name), pricing: i.pricing })) }));
      const variationGroups = groups.filter((g) => g.type === 'variation');
      if (variationGroups.length > 1) warnings.push(`${where}: ${variationGroups.length} variation groups; only the first becomes variants, the others become options.`);
      const vg = variationGroups[0];
      const itemVariants: VariantRow[] = [];
      if (vg && vg.values.length) {
        if (!vg.isMandatory) warnings.push(`${where}: variation group "${vg.label}" is not mandatory; the customer is still asked.`);
        if (!optionPrices) warnings.push(`${where}: variation prices are added to the base price ${euro(base ?? 0)}; check the totals.`);
        vg.values.forEach((v, j) => {
          const vp = priceOf(v.pricing) ?? 0;
          if (v.pricing && typeof v.pricing.eatIn === 'number' && typeof v.pricing.takeAway === 'number' && v.pricing.eatIn !== v.pricing.takeAway) {
            warnings.push(`${where} › ${v.name}: eat-in ${euro(v.pricing.eatIn)} differs from takeaway ${euro(v.pricing.takeAway)}; using eat-in.`);
          }
          const price = (optionPrices ? 0 : base ?? 0) + vp;
          if (price % 10 !== 0) warnings.push(`${where} › ${v.name}: unusual price ${euro(price)}.`);
          let vid = `${id}_${slug(v.name)}`;
          while (itemVariants.some((x) => x.id === vid)) vid += '_';
          itemVariants.push({ id: vid, item_id: id, name_el: v.name, price_cents: price, is_default: 0, sort_order: j + 1 });
        });
      } else {
        if (optionPrices) warnings.push(`${where}: priced by option but has no variation group; using ${euro(base ?? 0)}.`);
        itemVariants.push({ id, item_id: id, name_el: 'Κανονικό', price_cents: base ?? 0, is_default: 1, sort_order: 1 });
      }
      if (itemVariants.some((v) => v.price_cents === 0)) warnings.push(`${where}: a variant costs €0.00.`);

      const itemOptions: OptionRow[] = [];
      let optOrder = 0;
      for (const g of groups) {
        if (g === vg) continue;
        if (!g.values.length) {
          warnings.push(`${where}: empty option group "${g.label}"; skipped.`);
          continue;
        }
        let label = g.label;
        if (!label) {
          label = 'Επιλογές';
          warnings.push(`${where}: an option group has no name; shown as "${label}".`);
        }
        const baseKey = GROUP_KEYS[plain(label)] ?? slug(label);
        let key = baseKey;
        for (let n = 2; itemOptions.some((o) => o.name === key); n++) key = `${baseKey}_${n}`;
        const values: string[] = [];
        const prices: Record<string, number> = {};
        for (const v of g.values) {
          if (!v.name) continue;
          if (values.some((x) => plain(x) === plain(v.name))) {
            warnings.push(`${where} › ${label}: duplicate value "${v.name}"; kept once.`);
            continue;
          }
          values.push(v.name);
          const vp = priceOf(v.pricing);
          if (vp) prices[v.name] = vp;
          const pr = v.pricing;
          if (pr && typeof pr.eatIn === 'number' && typeof pr.takeAway === 'number' && pr.eatIn !== pr.takeAway) {
            warnings.push(`${where} › ${label} › ${v.name}: eat-in surcharge ${euro(pr.eatIn)} but takeaway ${euro(pr.takeAway)}; using eat-in ${euro(pr.eatIn)}.`);
          }
          if (vp !== null && vp % 10 !== 0) warnings.push(`${where} › ${label} › ${v.name}: unusual surcharge ${euro(vp)}.`);
          if (vp !== null && vp >= 1000) warnings.push(`${where} › ${label} › ${v.name}: large surcharge ${euro(vp)} on top of the item price.`);
          if (itemVariants.length > 1 && itemVariants.some((x) => plain(x.name_el) === plain(v.name))) {
            warnings.push(`${where}: "${v.name}" is both a size and an extra (${label}); a customer could pay for it twice.`);
          }
        }
        const required = g.isMandatory ? 1 : 0;
        if (required && values.length === 1) warnings.push(`${where}: mandatory group "${label}" has one value "${values[0]}"; it is selected automatically.`);
        const multi = g.type === 'multiple' ? 1 : 0;
        if (g.type !== 'single' && g.type !== 'multiple') warnings.push(`${where}: unknown group type "${g.type}" for "${label}"; treated as single choice.`);
        const lower = values.map((v) => v.toLowerCase());
        const question = values.length <= 3 && !multi ? `${lower.join(' ή ')};` : `${label.toLowerCase()};`;
        itemOptions.push({ item_id: id, name: key, label_el: label, question_el: question, values, prices, required, multi, sort_order: ++optOrder });
      }

      items.push({ id, name_el: name, category, description: clean(dish.description) || null, aliases: aliasesFor(name, category), sort_order: ++order });
      variants.push(...itemVariants);
      options.push(...itemOptions);
    }
  }
  return { items, variants, options, warnings };
}

// ---------- SQL ----------

export interface Stmt {
  sql: string;
  args: (string | number | null)[];
}

/**
 * Statements that make the imported menu the listed menu. Items and variants that are not in
 * it are unlisted, not deleted, so drafts and past orders that refer to them stay valid.
 */
export function menuStatements(r: ImportResult): Stmt[] {
  const s: Stmt[] = [
    { sql: 'UPDATE items SET listed = 0', args: [] },
    { sql: 'UPDATE item_variants SET listed = 0', args: [] },
    { sql: 'DELETE FROM item_options', args: [] },
  ];
  for (const it of r.items) {
    s.push({
      sql: `INSERT INTO items (id, name_el, category, description, aliases, sort_order, available, listed) VALUES (?, ?, ?, ?, ?, ?, 1, 1) ON CONFLICT(id) DO UPDATE SET name_el = excluded.name_el, category = excluded.category, description = excluded.description, aliases = excluded.aliases, sort_order = excluded.sort_order, listed = 1`,
      args: [it.id, it.name_el, it.category, it.description, JSON.stringify(it.aliases), it.sort_order],
    });
  }
  for (const v of r.variants) {
    s.push({
      sql: `INSERT INTO item_variants (id, item_id, name_el, price_cents, is_default, sort_order, listed) VALUES (?, ?, ?, ?, ?, ?, 1) ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, name_el = excluded.name_el, price_cents = excluded.price_cents, is_default = excluded.is_default, sort_order = excluded.sort_order, listed = 1`,
      args: [v.id, v.item_id, v.name_el, v.price_cents, v.is_default, v.sort_order],
    });
  }
  for (const o of r.options) {
    s.push({
      sql: `INSERT INTO item_options (item_id, name, label_el, question_el, values_json, prices_json, required, multi, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [o.item_id, o.name, o.label_el, o.question_el, JSON.stringify(o.values), JSON.stringify(o.prices), o.required, o.multi, o.sort_order],
    });
  }
  return s;
}

function literal(v: string | number | null): string {
  if (v === null) return 'NULL';
  if (typeof v === 'number') return String(Math.trunc(v));
  return `'${v.replace(/'/g, "''")}'`;
}

/** The same statements as a SQL file, one statement per line (works with `wrangler d1 execute`). */
export function menuSql(r: ImportResult): string {
  const lines = menuStatements(r).map((st) => {
    let i = 0;
    return st.sql.replace(/\?/g, () => literal(st.args[i++])) + ';';
  });
  return `-- Generated by scripts/import-menu.ts from seed/menu-source.json. Do not edit by hand.\n${lines.join('\n')}\n`;
}
