import { env } from 'cloudflare:workers';
import type { AiServices, ParseOutput } from '../src/ai/types';
import { handleRequest } from '../src/app';
import { runScheduled } from '../src/cron';
import { loadConfig } from '../src/env';

export const T0 = new Date('2026-12-01T17:40:00Z');
export const clock = { now: new Date(T0) };
export function advance(sec: number) {
  clock.now = new Date(clock.now.getTime() + sec * 1000);
}

export interface FakeAiControl {
  transcript: string;
  parse: (text: string, draft: unknown[]) => ParseOutput;
  transcribeCalls: number;
  parseCalls: number;
  failTranscribe: number;
}

export function makeAi(): { ai: AiServices; ctl: FakeAiControl } {
  const ctl: FakeAiControl = {
    transcript: 'Θέλω ένα banoffee',
    parse: () => ({ ops: [{ op: 'add', item_id: 'banoffee', variant_id: null, qty: 1, options: [], note: null }], not_found: [] }),
    transcribeCalls: 0,
    parseCalls: 0,
    failTranscribe: 0,
  };
  const ai: AiServices = {
    async transcribe() {
      ctl.transcribeCalls++;
      if (ctl.failTranscribe > 0) {
        ctl.failTranscribe--;
        throw new Error('fake failure');
      }
      return ctl.transcript;
    },
    async parseOrder(text, _menu, draft) {
      ctl.parseCalls++;
      return ctl.parse(text, draft);
    },
  };
  return { ai, ctl };
}

let current = makeAi();
export function ai() {
  return current.ctl;
}

export const testEnv = () => ({ ...env, STAFF_ACCESS_MODE: 'dev-open', AI_PROVIDER: 'fake' });

export async function call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; form?: FormData; table?: number | null; host?: string } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const table = opts.table === undefined ? 7 : opts.table;
  if (table !== null && !headers['X-Table-Token']) headers['X-Table-Token'] = `${table}.dev-token-${table}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await handleRequest(new Request(`http://${opts.host ?? 'localhost'}${path}`, { method, headers, body }), testEnv(), {
    ai: current.ai,
    now: () => clock.now,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

export async function staff(method: string, path: string, body?: unknown, shift = true) {
  return call(method, path, { body, table: null, headers: shift ? { 'X-Staff-Shift': 'active' } : {} });
}

/** Opens the shop: switch on + a fresh heartbeat. */
export async function openShop() {
  await staff('PUT', '/staff/api/shop', { accepting: true });
  await staff('GET', '/staff/api/orders');
}

export async function cron() {
  return runScheduled(env.DB, loadConfig(testEnv()), clock.now);
}

export async function seed() {
  current = makeAi();
  clock.now = new Date(T0);
  const db = env.DB;
  await db.batch([
    db.prepare('DELETE FROM order_lines'),
    db.prepare('DELETE FROM orders'),
    db.prepare('DELETE FROM draft_lines'),
    db.prepare('DELETE FROM drafts'),
    db.prepare('DELETE FROM rate_limits'),
    db.prepare('DELETE FROM item_options'),
    db.prepare('DELETE FROM item_variants'),
    db.prepare('DELETE FROM items'),
    db.prepare('DELETE FROM shop_tables'),
    db.prepare('UPDATE shop_state SET accepting = 0, last_seen_at = NULL'),
    db.prepare(
      `INSERT INTO items (id, name_el, category, aliases, sort_order) VALUES
       ('banoffee','Μπανόφι','cakes','["banoffee","μπανόφι"]',1),
       ('freddo_espresso','Φρέντο εσπρέσο','coffee','["φρέντο εσπρέσο","φρέντο"]',2)`,
    ),
    db.prepare(
      `INSERT INTO item_variants (id, item_id, name_el, price_cents, is_default, sort_order) VALUES
       ('banoffee_slice','banoffee','Κομμάτι',450,1,1),('banoffee_whole','banoffee','Ολόκληρο',3200,0,2),
       ('freddo_espresso','freddo_espresso','Κανονικό',300,1,1)`,
    ),
    db.prepare(`INSERT INTO item_options (item_id, name, question_el, values_json, required) VALUES ('freddo_espresso','sugar','πόση ζάχαρη;','["σκέτο","μέτριο","γλυκό"]',1)`),
    db.prepare(`INSERT INTO shop_tables (id, token) VALUES (1,'dev-token-1'),(2,'dev-token-2'),(7,'dev-token-7')`),
  ]);
}

// ---------- synthetic audio ----------

function vint(n: number): number[] {
  // 8-byte size vint, enough for test files
  const out = [0x01];
  for (let i = 6; i >= 0; i--) out.push(Math.floor(n / 2 ** (8 * i)) & 0xff);
  return out;
}
function el(id: number[], payload: number[]): number[] {
  return [...id, ...vint(payload.length), ...payload];
}
const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** A minimal WebM with one Opus track and `seconds` of 20 ms CELT packets (TOC config 31, code 0). */
export function webmOpus(seconds: number, opts: { codec?: string; pad?: number } = {}): Uint8Array {
  const codec = Array.from(new TextEncoder().encode(opts.codec ?? 'A_OPUS'));
  const header = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Array.from(new TextEncoder().encode('webm'))));
  const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], [...el([0xd7], [1]), ...el([0x86], codec)]));
  const blocks: number[] = [];
  const packets = Math.round((seconds * 1000) / 20);
  for (let i = 0; i < packets; i++) {
    // SimpleBlock: track 1 (0x81), timecode 0, flags 0x80, TOC 0xf8 (config 31, 20 ms, 1 frame), 3 bytes payload
    blocks.push(...el([0xa3], [0x81, 0x00, 0x00, 0x80, 0xf8, 1, 2, 3, ...new Array(opts.pad ?? 0).fill(0)]));
  }
  // Cluster and Segment with "unknown" size, like browser MediaRecorder output
  const cluster = [0x1f, 0x43, 0xb6, 0x75, ...UNKNOWN, ...el([0xe7], [0]), ...blocks];
  const segment = [0x18, 0x53, 0x80, 0x67, ...UNKNOWN, ...tracks, ...cluster];
  return new Uint8Array([...header, ...segment]);
}

export function voiceForm(audio: Uint8Array, draftId?: string): FormData {
  const f = new FormData();
  f.append('audio', new Blob([audio], { type: 'audio/webm' }), 'order.webm');
  if (draftId) f.append('draft_id', draftId);
  return f;
}
