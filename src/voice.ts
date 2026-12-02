import { measureAudio } from './audio';
import type { DraftLineForModel, MenuForModel, ParseOutput } from './ai/types';
import { requireShopOpen, type Ctx } from './context';
import { addLine, findLine, loadDraft, newDraft, normalizeLine, renderDraft, requireOpen, saveDraft, setOption, setVariant, type Draft, type Line } from './draft';
import { ApiError } from './http';
import { loadMenu, transcriptionKeywords, type Menu } from './menu';
import { DAY, hit, LIMITS } from './ratelimit';
import { cleanText } from './util';

/** POST /api/voice (6.3). Check order: table, shop open, draft; per-table limit; size; format+length; daily cap. */
export async function handleVoice(ctx: Ctx, tableId: number, req: Request): Promise<Response> {
  await requireShopOpen(ctx);

  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > ctx.cfg.maxAudioBytes + 64 * 1024) throw new ApiError('too_large');
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError('bad_request');
  }
  const draftIdField = form.get('draft_id');
  let draft: Draft;
  if (draftIdField !== null && draftIdField !== '') {
    draft = await loadDraft(ctx, tableId, draftIdField);
    requireOpen(draft);
  } else {
    draft = newDraft(tableId);
  }

  await hit(ctx.db, ctx.now, `voice:table:${tableId}`, LIMITS.voice);

  const audio = form.get('audio');
  if (!audio || typeof audio === 'string') throw new ApiError('bad_request');
  if (audio.size > ctx.cfg.maxAudioBytes) throw new ApiError('too_large');
  const bytes = new Uint8Array(await audio.arrayBuffer());

  const m = measureAudio(bytes);
  if (!m.ok) throw new ApiError('bad_request', { reason: 'unreadable_audio' });
  if (m.seconds > ctx.cfg.maxAudioSeconds + 1) throw new ApiError('too_large');

  // Shop-wide daily cap, counted only now, just before the AI call (review finding 2).
  await hit(ctx.db, ctx.now, 'voice:all', [{ name: 'd', windowSec: DAY, max: ctx.cfg.maxVoiceCallsPerDay }], 'daily_limit');

  const menu = await loadMenu(ctx.db);
  const mime = m.format === 'webm' ? 'audio/webm' : 'audio/mp4';
  const transcript = cleanText(await withRetry(() => ctx.ai.transcribe(bytes, mime, transcriptionKeywords(menu))), 500);
  if (!transcript) throw new ApiError('not_understood');

  const parsed = await withRetry(async () => {
    const out = await ctx.ai.parseOrder(transcript, menuForModel(menu), draftForModel(draft));
    if (!out || !Array.isArray(out.ops) || !Array.isArray(out.not_found)) throw new Error('invalid model output');
    return out;
  });

  draft.transcript = transcript;
  draft.used_voice = true;
  const changed = applyModelOps(draft, menu, parsed, ctx.cfg.maxLinesPerDraft);
  if (!changed && draft.lines.length === 0) {
    throw new ApiError('not_understood', { heard: transcript, not_found: draft.not_found, unavailable: draft.unavailable });
  }
  if (!(await saveDraft(ctx, draft))) {
    throw new ApiError('changed', { draft: renderDraft(await loadDraft(ctx, tableId, draft.id), menu) });
  }
  return Response.json(renderDraft(draft, menu), { status: 200, headers: { 'Cache-Control': 'no-store' } });
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (first) {
    // Logged on the server only; the customer gets the generic ai_failed message.
    console.error('AI call failed, retrying once:', String(first));
    try {
      return await fn();
    } catch (second) {
      console.error('AI call failed again:', String(second));
      throw new ApiError('ai_failed');
    }
  }
}

/** The model only ever sees available items (9.1). */
function menuForModel(menu: Menu): MenuForModel[] {
  return menu.items
    .filter((it) => it.available && it.variants.length)
    .map((it) => ({
      id: it.id,
      names: [it.name.toLowerCase(), ...it.aliases],
      variants: it.variants.map((v) => ({ id: v.id, name: v.name.toLowerCase() })),
      options: it.options.map((o) => ({ name: o.name, label: o.label.toLowerCase(), values: o.values, required: o.required, multi: o.multi })),
    }));
}

function draftForModel(d: Draft): DraftLineForModel[] {
  return d.lines.map((l) => ({ line_id: l.line_id, item_id: l.item_id, variant_id: l.variant_id, qty: l.qty, options: l.options, note: l.note }));
}

/**
 * Server-side validation of the model's operations (9.3). Anything invalid is dropped, never
 * trusted: unknown items go to not_found, sold-out items to unavailable, bad option values are
 * removed so they get asked, notes are cleaned and cut to 80 characters.
 * Returns whether the draft changed.
 */
export function applyModelOps(d: Draft, menu: Menu, out: ParseOutput, maxLines: number): boolean {
  d.not_found = out.not_found.map((x) => cleanText(x, 80)).filter((x): x is string => !!x).slice(0, 5);
  d.unavailable = [];
  let changed = false;
  for (const raw of out.ops.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue;
    const op = raw as Record<string, unknown>;
    try {
      switch (op.op) {
        case 'add': {
          const item = typeof op.item_id === 'string' ? menu.byId.get(op.item_id) : undefined;
          if (!item || !item.variants.length) {
            if (typeof op.item_id === 'string') d.not_found.push(cleanText(op.item_id, 80) ?? '');
            continue;
          }
          if (!item.available) {
            d.unavailable.push(item.name);
            continue;
          }
          const qty = typeof op.qty === 'number' && Number.isInteger(op.qty) && op.qty >= 1 && op.qty <= 20 ? op.qty : 1;
          const vid = typeof op.variant_id === 'string' && menu.variantById.get(op.variant_id)?.item.id === item.id ? op.variant_id : null;
          const line = addLine(d, menu, item, vid, qty, {}, cleanText(op.note, 80), maxLines);
          applyOptionPairs(line, menu, optionPairs(op.options));
          normalizeLine(line, menu);
          changed = true;
          break;
        }
        case 'set_qty': {
          const l = findLine(d, op.line_id);
          if (typeof op.qty === 'number' && Number.isInteger(op.qty) && op.qty >= 1 && op.qty <= 20) {
            l.qty = op.qty;
            changed = true;
          }
          break;
        }
        case 'remove': {
          const l = findLine(d, op.line_id);
          d.lines = d.lines.filter((x) => x !== l);
          changed = true;
          break;
        }
        case 'set_variant':
          if (typeof op.variant_id === 'string') {
            setVariant(findLine(d, op.line_id), menu, op.variant_id);
            changed = true;
          }
          break;
        case 'set_option': {
          const l = findLine(d, op.line_id);
          const pairs = optionPairs(op.options);
          if (!pairs.length && typeof op.name === 'string') pairs.push({ name: op.name, value: op.value });
          if (applyOptionPairs(l, menu, pairs)) changed = true;
          break;
        }
        case 'set_note':
          findLine(d, op.line_id).note = cleanText(op.note, 80);
          changed = true;
          break;
      }
    } catch (e) {
      if (e instanceof ApiError && e.extra.reason === 'too_many_lines') throw e;
      // Any other invalid operation (unknown line, wrong variant…) is ignored.
    }
  }
  d.not_found = d.not_found.filter(Boolean).slice(0, 5);
  return changed;
}

/**
 * Applies the model's {name, value} pairs to a line. Pairs with the same name are one answer:
 * for a multi-select option they become the list of chosen values (replacing the old list), for a
 * single-choice option the last valid value wins. Invalid names and values are dropped, so a
 * required option that ends up missing is asked by the server. Returns whether anything was set.
 */
function applyOptionPairs(line: Line, menu: Menu, pairs: { name: string; value: unknown }[]): boolean {
  const item = menu.byId.get(line.item_id);
  if (!item) return false;
  const grouped = new Map<string, string[]>();
  for (const p of pairs) {
    const o = item.options.find((x) => x.name === p.name);
    if (!o || typeof p.value !== 'string' || !o.values.includes(p.value)) continue;
    grouped.set(o.name, [...(grouped.get(o.name) ?? []), p.value]);
  }
  for (const [name, values] of grouped) {
    const o = item.options.find((x) => x.name === name)!;
    setOption(line, menu, name, o.multi ? values : values[values.length - 1]);
  }
  return grouped.size > 0;
}

function optionPairs(v: unknown): { name: string; value: unknown }[] {
  if (Array.isArray(v)) {
    return v
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).name === 'string')
      .map((x) => ({ name: x.name as string, value: x.value }));
  }
  if (v && typeof v === 'object') return Object.entries(v as Record<string, unknown>).map(([name, value]) => ({ name, value }));
  return [];
}
