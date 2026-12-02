import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiAi, geminiText } from '../src/ai/gemini';

// No network: fetch is replaced with a stub that records the request.
function stubFetch(responseBody: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(responseBody), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

const reply = (text: string) => ({
  status: 'completed',
  steps: [
    { type: 'thought', signature: 'x' },
    { type: 'model_output', content: [{ type: 'text', text }] },
  ],
});

afterEach(() => vi.unstubAllGlobals());

describe('gemini provider', () => {
  it('sends audio to the Interactions API with the key header and store:false', async () => {
    const calls = stubFetch(reply(' Θέλω ένα φρέντο \n'));
    const ai = createGeminiAi('test-key', 'gemini-3.5-flash-lite');
    const text = await ai.transcribe(new Uint8Array([1, 2, 3]), 'audio/webm;codecs=opus', ['φρέντο', 'μπανόφι']);
    expect(text).toBe('Θέλω ένα φρέντο');
    const { url, init } = calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gemini-3.5-flash-lite');
    expect(body.store).toBe(false);
    expect(body.input[1]).toEqual({ type: 'audio', data: 'AQID', mime_type: 'audio/webm' });
    expect(body.system_instruction).toContain('μπανόφι');
  });

  it('maps iPhone audio/mp4 to audio/m4a', async () => {
    const calls = stubFetch(reply('x'));
    await createGeminiAi('k', 'm').transcribe(new Uint8Array([0]), 'audio/mp4', []);
    expect(JSON.parse(calls[0].init.body as string).input[1].mime_type).toBe('audio/m4a');
  });

  it('parses structured order output and sends the schema', async () => {
    const out = { ops: [{ op: 'add', item_id: 'banoffee' }], not_found: [] };
    const calls = stubFetch(reply(JSON.stringify(out)));
    const result = await createGeminiAi('k', 'm').parseOrder('ένα μπανόφι', [], []);
    expect(result).toEqual(out);
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.response_format.mime_type).toBe('application/json');
    expect(body.response_format.schema.required).toEqual(['ops', 'not_found']);
  });

  it('fails clearly on HTTP errors and invalid JSON', async () => {
    stubFetch({ error: 'bad key' }, 403);
    await expect(createGeminiAi('k', 'm').parseOrder('x', [], [])).rejects.toThrow(/gemini failed: 403/);
    stubFetch(reply('not json'));
    await expect(createGeminiAi('k', 'm').parseOrder('x', [], [])).rejects.toThrow(/invalid JSON/);
  });

  it('joins all model_output text blocks and ignores other steps', () => {
    expect(
      geminiText({
        steps: [
          { type: 'model_output', content: [{ type: 'text', text: 'a' }, { type: 'image' }] },
          { type: 'thought' },
          { type: 'model_output', content: [{ type: 'text', text: 'b' }] },
        ],
      }),
    ).toBe('ab');
    expect(geminiText({})).toBe('');
  });
});
