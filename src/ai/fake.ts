import type { AiServices, MenuForModel, ParseOutput } from './types';

/**
 * Offline stand-in for local development: no network, no cost.
 * The transcriber returns a fixed sentence; the parser matches menu names in the text.
 * It understands only simple phrases such as "δύο φρέντο σκέτο και ένα μπανόφι".
 */
const NUMBERS: Record<string, number> = {
  ένα: 1, ενα: 1, έναν: 1, εναν: 1, μια: 1, μία: 1, ένας: 1, ενας: 1,
  δύο: 2, δυο: 2, τρία: 3, τρια: 3, τρεις: 3, τέσσερα: 4, τεσσερα: 4, τέσσερις: 4, πέντε: 5, πεντε: 5,
};

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function fakeParse(text: string, menu: MenuForModel[]): ParseOutput {
  const t = norm(text);
  const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const ops: unknown[] = [];
  for (const item of menu) {
    const names = item.names.map(norm).sort((a, b) => b.length - a.length);
    const hit = names.find((n) => t.includes(n));
    if (!hit) continue;
    const firstWord = hit.split(' ')[0];
    const idx = words.indexOf(firstWord);
    let qty = 1;
    if (idx > 0) {
      const before = words[idx - 1];
      qty = NUMBERS[before] ?? (/^\d+$/.test(before) ? Number(before) : 1);
    }
    let variant_id: string | null = item.variants.length === 1 ? item.variants[0].id : null;
    for (const v of item.variants) if (t.includes(norm(v.name))) variant_id = v.id;
    const options: { name: string; value: string }[] = [];
    for (const o of item.options) {
      const said = o.values.filter((x) => norm(x).length > 2 && t.includes(norm(x).slice(0, -1)));
      for (const val of o.multi ? said : said.slice(0, 1)) options.push({ name: o.name, value: val });
    }
    ops.push({ op: 'add', item_id: item.id, variant_id, qty, options, note: null });
  }
  return { ops, not_found: ops.length ? [] : [text.slice(0, 80)] };
}

export function createFakeAi(transcript = 'Θέλω ένα banoffee'): AiServices {
  return {
    async transcribe() {
      return transcript;
    },
    async parseOrder(text, menu) {
      return fakeParse(text, menu);
    },
  };
}
