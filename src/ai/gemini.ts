import { SCHEMA, SYSTEM } from './openai';
import { AiError, type AiServices, type DraftLineForModel, type MenuForModel, type ParseOutput } from './types';

/**
 * Google Gemini implementation: Gemini does both steps (audio → text, text → edit operations).
 * Uses the Interactions API, which Google's docs describe as of Dec 2026:
 *   POST /v1beta/interactions, header x-goog-api-key, Api-Revision 2026-05-20,
 *   input [{type:"text"}, {type:"audio", data, mime_type}], response_format with a JSON schema,
 *   text output in steps[type=model_output].content[type=text].
 * store:false so Google does not keep the request (it stores interactions by default).
 * Not verified against the live API yet: whether audio/mp4 from iPhones is accepted (sent as audio/m4a).
 */
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';

const TRANSCRIBE_INSTRUCTION = [
  "Transcribe this Greek café customer's spoken order exactly as said, in Greek script.",
  'Return only the transcript text, with no comments, quotes or translation.',
  'If nothing intelligible is said, return an empty string.',
  'Product names that may occur:',
].join('\n');

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Gemini lists audio/webm and audio/m4a; browsers send e.g. "audio/webm;codecs=opus" or "audio/mp4". */
function geminiMime(mimeType: string): string {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  return base === 'audio/mp4' || base === 'video/mp4' ? 'audio/m4a' : base === 'video/webm' ? 'audio/webm' : base;
}

/** Concatenates every text block of every model_output step. */
export function geminiText(body: unknown): string {
  const steps = (body as { steps?: unknown })?.steps;
  if (!Array.isArray(steps)) return '';
  let out = '';
  for (const step of steps as { type?: string; content?: unknown }[]) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue;
    for (const c of step.content as { type?: string; text?: unknown }[]) {
      if (c?.type === 'text' && typeof c.text === 'string') out += c.text;
    }
  }
  return out;
}

export function createGeminiAi(apiKey: string, model: string): AiServices {
  async function call(payload: Record<string, unknown>, timeoutMs: number): Promise<string> {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json', 'Api-Revision': API_REVISION },
      body: JSON.stringify({ model, store: false, ...payload }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new AiError(`gemini failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { status?: string };
    if (body.status && body.status !== 'completed') throw new AiError(`gemini status: ${body.status}`);
    return geminiText(body);
  }

  return {
    async transcribe(audio, mimeType, keywords) {
      const hints = keywords.map((k) => k.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean).join(', ');
      const text = await call(
        {
          system_instruction: `${TRANSCRIBE_INSTRUCTION} ${hints}`,
          input: [
            { type: 'text', text: 'Transcribe this recording.' },
            { type: 'audio', data: toBase64(audio), mime_type: geminiMime(mimeType) },
          ],
          generation_config: { max_output_tokens: 400 },
        },
        15000,
      );
      return text.trim();
    },

    async parseOrder(text: string, menu: MenuForModel[], draft: DraftLineForModel[]): Promise<ParseOutput> {
      const content = await call(
        {
          system_instruction: `${SYSTEM}\n\nMENU (JSON):\n${JSON.stringify(menu)}\n\nCURRENT DRAFT (JSON):\n${JSON.stringify(draft)}`,
          input: [{ type: 'text', text }],
          response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA },
          generation_config: { max_output_tokens: 800 },
        },
        10000,
      );
      if (!content) throw new AiError('empty model output');
      try {
        return JSON.parse(content) as ParseOutput;
      } catch {
        throw new AiError('invalid JSON from model');
      }
    },
  };
}
