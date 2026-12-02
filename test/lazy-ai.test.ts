import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { lazyAi } from '../src/index';
import { seed } from './helpers';

beforeEach(seed);

describe('AI is set up only when voice uses it', () => {
  it('does not build the provider until a voice call, then builds it once', async () => {
    const make = vi.fn(() => ({ transcribe: async () => 'x', parseOrder: async () => ({ ops: [], not_found: [] }) }));
    const ai = lazyAi(make);
    expect(make).not.toHaveBeenCalled();
    await ai.transcribe(new Uint8Array(), 'audio/webm', []);
    await ai.parseOrder('x', [], []);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('turns a setup error into a rejected promise, not a crash', async () => {
    const ai = lazyAi(() => {
      throw new Error('GEMINI_API_KEY is not set');
    });
    await expect(ai.transcribe(new Uint8Array(), 'audio/webm', [])).rejects.toThrow('GEMINI_API_KEY');
  });

  it('serves the menu and tap ordering when the AI key is missing', async () => {
    const e = { ...env, STAFF_ACCESS_MODE: 'dev-open', AI_PROVIDER: 'gemini', GEMINI_API_KEY: '' } as any;
    const h = { 'X-Table-Token': '7.dev-token-7', 'Content-Type': 'application/json' };
    const menu = await worker.fetch(new Request('http://localhost/api/menu', { headers: h }), e);
    expect(menu.status).toBe(200);
    const draft = await worker.fetch(
      new Request('http://localhost/api/drafts', { method: 'POST', headers: h, body: JSON.stringify({ ops: [{ op: 'add', variant_id: 'banoffee_slice', qty: 1 }] }) }),
      e,
    );
    // Handled normally (the shop is closed in this test) instead of failing on the missing key.
    expect(draft.status).toBe(503);
    expect(((await draft.json()) as any).error.code).toBe('shop_closed');
    expect((await worker.fetch(new Request('http://localhost/t/7?k=dev-token-7'), e)).status).toBe(200);
  });
});
