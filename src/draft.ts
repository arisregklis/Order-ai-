import type { Ctx } from './context';
import { ApiError } from './http';
import { optionValues, unitCents, type Menu, type MenuItem, type OptionValue } from './menu';
import { cleanText, euro, iso, parseJson, randomId } from './util';

export interface Line {
  line_id: string;
  position: number;
  item_id: string;
  variant_id: string | null;
  qty: number;
  /** Single-choice options hold a string, multi-select options an array of strings. */
  options: Record<string, OptionValue>;
  note: string | null;
  /** Unit price shown to the customer: variant price plus option surcharges. */
  quoted_cents: number | null;
}

export interface Draft {
  id: string;
  table_id: number;
  status: string;
  transcript: string | null;
  used_voice: boolean;
  version: number;
  next_line: number;
  not_found: string[];
  unavailable: string[];
  lines: Line[];
  isNew: boolean;
}

export function newDraft(tableId: number): Draft {
  return {
    id: randomId('d_'),
    table_id: tableId,
    status: 'open',
    transcript: null,
    used_voice: false,
    version: 0,
    next_line: 1,
    not_found: [],
    unavailable: [],
    lines: [],
    isNew: true,
  };
}

/** Loads a draft of this table. Another table's draft is reported as not found (spec 6, Ownership). */
export async function loadDraft(ctx: Ctx, tableId: number, id: unknown): Promise<Draft> {
  if (typeof id !== 'string' || !/^d_[0-9a-f]{32}$/.test(id)) throw new ApiError('not_found');
  const [d, lines] = await ctx.db.batch([
    ctx.db.prepare('SELECT * FROM drafts WHERE id = ? AND table_id = ?').bind(id, tableId),
    ctx.db
      .prepare('SELECT l.* FROM draft_lines l JOIN drafts d ON d.id = l.draft_id WHERE l.draft_id = ? AND d.table_id = ? ORDER BY l.position')
      .bind(id, tableId),
  ]);
  const r = d.results[0] as Record<string, unknown> | undefined;
  if (!r) throw new ApiError('not_found');
  return {
    id,
    table_id: tableId,
    status: String(r.status),
    transcript: (r.transcript as string | null) ?? null,
    used_voice: r.used_voice === 1,
    version: Number(r.version),
    next_line: Number(r.next_line),
    not_found: parseJson<string[]>(r.not_found_json as string, []),
    unavailable: parseJson<string[]>(r.unavailable_json as string, []),
    isNew: false,
    lines: (lines.results as Record<string, unknown>[]).map((l) => ({
      line_id: String(l.line_id),
      position: Number(l.position),
      item_id: String(l.item_id),
      variant_id: (l.variant_id as string | null) ?? null,
      qty: Number(l.qty),
      options: parseJson<Record<string, OptionValue>>(l.options_json as string, {}),
      note: (l.note as string | null) ?? null,
      quoted_cents: l.quoted_cents === null ? null : Number(l.quoted_cents),
    })),
  };
}

export function requireOpen(d: Draft) {
  if (d.status !== 'open') throw new ApiError('draft_closed');
}

// ---------- edits ----------

export function addLine(d: Draft, menu: Menu, item: MenuItem, variantId: string | null, qty: number, options: Record<string, unknown>, note: string | null, maxLines: number): Line {
  if (d.lines.length >= maxLines) throw new ApiError('bad_request', { reason: 'too_many_lines' });
  const line: Line = {
    line_id: `l${d.next_line}`,
    position: d.next_line,
    item_id: item.id,
    variant_id: null,
    qty,
    options: {},
    note,
    quoted_cents: null,
  };
  d.next_line++;
  d.lines.push(line);
  if (variantId) setVariant(line, menu, variantId);
  for (const [k, v] of Object.entries(options)) setOption(line, menu, k, v);
  normalizeLine(line, menu);
  return line;
}

export function findLine(d: Draft, lineId: unknown): Line {
  const l = d.lines.find((x) => x.line_id === lineId);
  if (!l) throw new ApiError('bad_request', { reason: 'unknown_line' });
  return l;
}

export function setVariant(line: Line, menu: Menu, variantId: string) {
  const v = menu.variantById.get(variantId);
  if (!v || v.item.id !== line.item_id) throw new ApiError('bad_request', { reason: 'invalid_variant' });
  line.variant_id = variantId;
  requote(line, menu);
}

/** Recomputes the line's unit price from the menu (variant + surcharges). The client never sends prices. */
export function requote(line: Line, menu: Menu) {
  line.quoted_cents = unitCents(menu, line);
}

/**
 * Sets one option of a line, replacing what was there.
 *  - single choice: value is one of the option's values
 *  - multi-select: value is a list of values (a single string is taken as a list of one);
 *    an empty list clears it
 *  - null clears the option (a required option is then asked again)
 */
export function setOption(line: Line, menu: Menu, name: string, value: unknown) {
  const item = menu.byId.get(line.item_id);
  const o = item?.options.find((x) => x.name === name);
  if (!o) throw new ApiError('bad_request', { reason: 'invalid_option' });
  if (value === null) {
    delete line.options[name];
  } else if (o.multi) {
    const list = typeof value === 'string' ? [value] : value;
    if (!Array.isArray(list) || list.length > o.values.length || !list.every((x) => typeof x === 'string' && o.values.includes(x))) {
      throw new ApiError('bad_request', { reason: 'invalid_option' });
    }
    const chosen = o.values.filter((x) => list.includes(x)); // menu order, no duplicates
    if (chosen.length) line.options[name] = chosen;
    else delete line.options[name];
  } else {
    if (typeof value !== 'string' || !o.values.includes(value)) throw new ApiError('bad_request', { reason: 'invalid_option' });
    line.options[name] = value;
  }
  requote(line, menu);
}

/** Drops option values that are no longer on the menu (after a menu change); returns whether any were dropped. */
export function pruneOptions(line: Line, item: MenuItem): boolean {
  let dropped = false;
  for (const [name, value] of Object.entries(line.options)) {
    const o = item.options.find((x) => x.name === name);
    const vals = optionValues(value);
    const keep = o ? vals.filter((v) => o.values.includes(v)) : [];
    if (keep.length === vals.length && o && o.multi === Array.isArray(value)) continue;
    dropped = true;
    if (!o || !keep.length) delete line.options[name];
    else line.options[name] = o.multi ? keep : keep[0];
  }
  return dropped;
}

export function validQty(q: unknown): number {
  if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > 20) throw new ApiError('bad_request', { reason: 'invalid_qty' });
  return q;
}

/**
 * Fills what has only one possible answer (spec 9.3 step 3): the variant when the item has
 * exactly one, and a required single-choice option with exactly one value.
 */
export function normalizeLine(line: Line, menu: Menu) {
  const item = menu.byId.get(line.item_id);
  if (!item) return;
  if (!line.variant_id && item.variants.length === 1) line.variant_id = item.variants[0].id;
  for (const o of item.options) {
    if (o.required && !o.multi && o.values.length === 1 && line.options[o.name] === undefined) line.options[o.name] = o.values[0];
  }
  requote(line, menu);
}

/** Tap edits (6.4 create, 6.6 PATCH). */
export function applyTapOps(d: Draft, menu: Menu, rawOps: unknown, maxLines: number, onlyAdd: boolean) {
  if (!Array.isArray(rawOps) || rawOps.length === 0 || rawOps.length > 40) throw new ApiError('bad_request');
  for (const raw of rawOps) {
    if (!raw || typeof raw !== 'object') throw new ApiError('bad_request');
    const op = raw as Record<string, unknown>;
    if (onlyAdd && op.op !== 'add') throw new ApiError('bad_request', { reason: 'only_add_allowed' });
    switch (op.op) {
      case 'add': {
        const v = typeof op.variant_id === 'string' ? menu.variantById.get(op.variant_id) : undefined;
        if (!v) throw new ApiError('bad_request', { reason: 'invalid_variant' });
        if (!v.item.available) throw new ApiError('changed', { reason: 'sold_out', item_id: v.item.id });
        const opts = op.options === undefined ? {} : op.options;
        if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new ApiError('bad_request');
        addLine(d, menu, v.item, v.variant.id, validQty(op.qty ?? 1), opts as Record<string, unknown>, cleanText(op.note, 80), maxLines);
        break;
      }
      case 'set_option':
        if (typeof op.option !== 'string') throw new ApiError('bad_request');
        setOption(findLine(d, op.line_id), menu, op.option, op.value);
        break;
      case 'set_qty':
        findLine(d, op.line_id).qty = validQty(op.qty);
        break;
      case 'remove': {
        const l = findLine(d, op.line_id);
        d.lines = d.lines.filter((x) => x !== l);
        break;
      }
      case 'remove_note':
        findLine(d, op.line_id).note = null;
        break;
      default:
        throw new ApiError('bad_request', { reason: 'unknown_op' });
    }
  }
}

/** Answer a question by tap (6.5). */
export function applyAnswer(d: Draft, menu: Menu, body: Record<string, unknown>) {
  const line = findLine(d, body.line_id);
  const item = menu.byId.get(line.item_id);
  if (!item) throw new ApiError('bad_request');
  if (typeof body.variant_id === 'string') setVariant(line, menu, body.variant_id);
  else if (typeof body.option === 'string') setOption(line, menu, body.option, body.value);
  else throw new ApiError('bad_request');
}

// ---------- persistence ----------

/**
 * Saves the whole draft in one D1 batch (a transaction). For an existing draft the write is
 * applied only if nobody changed the draft since it was read: the first statement claims the
 * draft with a fresh write_id, and every later statement runs only if that claim succeeded.
 * Returns false if the draft changed meanwhile.
 */
export async function saveDraft(ctx: Ctx, d: Draft): Promise<boolean> {
  const db = ctx.db;
  const now = iso(ctx.now);
  const writeId = randomId('w_');
  const stmts: D1PreparedStatement[] = [];
  const nf = JSON.stringify(d.not_found.slice(0, 5));
  const un = JSON.stringify(d.unavailable.slice(0, 5));
  if (d.isNew) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO drafts (id, table_id, status, transcript, used_voice, version, write_id, next_line, not_found_json, unavailable_json, created_at, updated_at)
           VALUES (?, ?, 'open', ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(d.id, d.table_id, d.transcript, d.used_voice ? 1 : 0, writeId, d.next_line, nf, un, now, now),
    );
  } else {
    stmts.push(
      db
        .prepare(
          `UPDATE drafts SET transcript = ?, used_voice = ?, version = version + 1, write_id = ?, next_line = ?,
             not_found_json = ?, unavailable_json = ?, updated_at = ?
           WHERE id = ? AND table_id = ? AND version = ? AND status = 'open'`,
        )
        .bind(d.transcript, d.used_voice ? 1 : 0, writeId, d.next_line, nf, un, now, d.id, d.table_id, d.version),
      db.prepare('DELETE FROM draft_lines WHERE draft_id = ? AND EXISTS (SELECT 1 FROM drafts WHERE id = ? AND write_id = ?)').bind(d.id, d.id, writeId),
    );
  }
  for (const l of d.lines) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO draft_lines (draft_id, line_id, position, item_id, variant_id, qty, options_json, note, quoted_cents)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM drafts WHERE id = ? AND write_id = ?)`,
        )
        .bind(d.id, l.line_id, l.position, l.item_id, l.variant_id, l.qty, JSON.stringify(l.options), l.note, l.quoted_cents, d.id, writeId),
    );
  }
  stmts.push(db.prepare('SELECT write_id, version FROM drafts WHERE id = ?').bind(d.id));
  const res = await db.batch(stmts);
  const check = res[res.length - 1].results[0] as { write_id: string; version: number } | undefined;
  if (check?.write_id !== writeId) return false;
  d.version = check.version;
  d.isNew = false;
  return true;
}

// ---------- rendering ----------

export interface Question {
  line_id: string;
  field: 'variant' | 'option';
  option?: string;
  /** true: several choices may be picked; answer with a list in `value`. */
  multi?: boolean;
  text: string;
  choices: ({ label: string; variant_id: string } | { label: string; value: string; price_cents?: number })[];
}

const price = (c: number) => `€${(c / 100).toFixed(2).replace('.', ',')}`;

/**
 * First missing detail, in the order lines were added: the variant first, then required options
 * in menu order (9.4). Options that are not required are never asked.
 */
export function nextQuestion(d: Draft, menu: Menu): Question | null {
  for (const l of [...d.lines].sort((a, b) => a.position - b.position)) {
    const item = menu.byId.get(l.item_id);
    if (!item || !item.available) continue;
    if (!l.variant_id) {
      return {
        line_id: l.line_id,
        field: 'variant',
        text: `${item.name}: ${item.variants.map((v) => v.name.toLowerCase()).join(' ή ')};`,
        choices: item.variants.map((v) => ({ label: `${v.name} ${price(v.price_cents)}`, variant_id: v.id })),
      };
    }
    for (const o of item.options) {
      if (o.required && optionValues(l.options[o.name]).length === 0) {
        return {
          line_id: l.line_id,
          field: 'option',
          option: o.name,
          ...(o.multi ? { multi: true } : {}),
          text: `${item.name}: ${o.question}`,
          choices: o.values.map((v) => {
            const label = v.charAt(0).toUpperCase() + v.slice(1);
            const c = o.prices[v];
            return c ? { label: `${label} +${price(c)}`, value: v, price_cents: c } : { label, value: v };
          }),
        };
      }
    }
  }
  return null;
}

/** A required detail a line still lacks, shown next to that line so the customer can add it. */
export interface MissingDetail {
  field: 'variant' | 'option';
  option?: string;
  /** Short name of what is missing, e.g. "Επιλογή" or "Γλυκύτητα". */
  label: string;
}

/** Every required detail the line still lacks, in the order nextQuestion asks them. */
export function missingDetails(l: Line, menu: Menu): MissingDetail[] {
  const item = menu.byId.get(l.item_id);
  if (!item || !item.available) return [];
  const out: MissingDetail[] = [];
  if (!l.variant_id) out.push({ field: 'variant', label: 'Μέγεθος' });
  for (const o of item.options) {
    if (o.required && optionValues(l.options[o.name]).length === 0) {
      out.push({ field: 'option', option: o.name, label: o.label || o.name });
    }
  }
  return out;
}

export function renderDraft(d: Draft, menu: Menu) {
  const lines = [...d.lines].sort((a, b) => a.position - b.position);
  const question = nextQuestion(d, menu);
  let total: number | null = 0;
  let allAvailable = true;
  const outLines = lines.map((l) => {
    const item = menu.byId.get(l.item_id);
    const v = l.variant_id ? menu.variantById.get(l.variant_id) : undefined;
    const available = !!item?.available && (!l.variant_id || !!v);
    if (!available) allAvailable = false;
    const unit = v ? unitCents(menu, l) : null;
    const extras = item ? optionDetails(item, l.options) : [];
    if (unit === null || total === null) total = null;
    else total += unit * l.qty;
    return {
      line_id: l.line_id,
      position: l.position,
      item_id: l.item_id,
      name: item?.name ?? l.item_id,
      variant_id: l.variant_id,
      variant_name: v?.variant.name ?? null,
      qty: l.qty,
      options: l.options,
      /** Chosen values in menu order with their surcharge, for display. */
      option_details: extras,
      options_cents: extras.reduce((s, x) => s + x.price_cents, 0),
      note: l.note,
      unit_cents: unit,
      available,
      /** Required choices still missing on this line; empty when complete. */
      missing: missingDetails(l, menu),
    };
  });
  const ready = d.status === 'open' && lines.length > 0 && question === null && allAvailable && total !== null;
  return {
    draft_id: d.id,
    status: d.status,
    transcript: d.transcript,
    lines: outLines,
    question,
    not_found: d.not_found,
    unavailable: d.unavailable,
    total_cents: lines.length ? total : null,
    ready_to_confirm: ready,
    confirm_text: ready ? confirmText(outLines, total as number) : null,
  };
}

export interface OptionDetail {
  option: string;
  label: string;
  value: string;
  price_cents: number;
}

/** A line's chosen option values in menu order, each with its surcharge (0 if free). */
export function optionDetails(item: MenuItem, options: Record<string, OptionValue>): OptionDetail[] {
  const out: OptionDetail[] = [];
  for (const o of item.options) {
    for (const v of optionValues(options[o.name])) out.push({ option: o.name, label: o.label, value: v, price_cents: o.prices[v] ?? 0 });
  }
  return out;
}

/** Built from a template, never by the model (9.3 step 8). Includes notes and surcharges. */
function confirmText(lines: { qty: number; name: string; variant_name: string | null; option_details: OptionDetail[]; note: string | null }[], total: number): string {
  const parts = lines.map((l) => {
    const extras = [
      l.variant_name && l.variant_name !== 'Κανονικό' ? l.variant_name.toLowerCase() : null,
      ...l.option_details.map((x) => (x.price_cents ? `${x.value.toLowerCase()} +${euro(x.price_cents)}` : x.value.toLowerCase())),
    ].filter(Boolean);
    const note = l.note ? ` (σημείωση: «${l.note}»)` : '';
    return `${l.qty} × ${l.name}${extras.length ? ` (${extras.join(', ')})` : ''}${note}`;
  });
  return `Θέλετε να παραγγείλετε ${parts.join(', ')}, σύνολο ${euro(total)};`;
}
