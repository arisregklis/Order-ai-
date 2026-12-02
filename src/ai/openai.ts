import { AiError, type AiServices, type DraftLineForModel, type MenuForModel, type ParseOutput } from './types';

/**
 * OpenAI implementation. UNTESTED: it is never called by the tests or by local development
 * (AI_PROVIDER defaults to "fake"). Before enabling it, check against OpenAI's current docs:
 *   - gpt-transcribe: multipart fields languages[] and keywords[]; that Greek ("el") is accepted.
 *   - the language model ID and whether it accepts temperature (it is not sent here).
 *   - strict structured output: every property required, additionalProperties false.
 */
export const SYSTEM = [
  "You convert a Greek café customer's spoken order into edit operations on their current draft.",
  'Use ONLY item and variant IDs from MENU, and line_id values from CURRENT DRAFT. Never invent items or prices.',
  'New item: op "add". If size/variant is missing, variant_id null. If a required option is missing, leave it out.',
  'Corrections to an existing line ("όχι, δύο"): set_qty / set_variant / set_option / set_note with its line_id.',
  '"ακύρωσε το Χ" means op "remove" with that line_id. Do not repeat lines that are unchanged.',
  'Options: copy values exactly from the item\'s options[].values. One {name, value} pair per chosen value.',
  'For an option with multi true the customer may choose several values: add one pair for each (e.g. two syrups = two pairs with the same name).',
  'set_option replaces that option\'s values on the line: for a multi option list every value it should have after the change.',
  'Only fill options the customer actually said. Never pick an option or extra on their behalf; the server asks what is required.',
  'Prices and surcharges are set by the server; never mention or compute them.',
  'Do not ask questions. Use note only for a short preparation request in the customer\'s own words.',
  'If something is not on the menu, put the customer\'s words in not_found.',
].join('\n');

const nullable = (t: string) => ({ type: [t, 'null'] });

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ops', 'not_found'],
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'line_id', 'item_id', 'variant_id', 'qty', 'options', 'note'],
        properties: {
          op: { type: 'string', enum: ['add', 'set_qty', 'remove', 'set_variant', 'set_option', 'set_note'] },
          line_id: nullable('string'),
          item_id: nullable('string'),
          variant_id: nullable('string'),
          qty: nullable('integer'),
          options: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'value'],
              properties: { name: { type: 'string' }, value: { type: 'string' } },
            },
          },
          note: nullable('string'),
        },
      },
    },
    not_found: { type: 'array', items: { type: 'string' } },
  },
};

export function createOpenAi(apiKey: string, sttModel: string, llmModel: string): AiServices {
  return {
    async transcribe(audio, mimeType, keywords) {
      const form = new FormData();
      form.append('model', sttModel);
      form.append('file', new Blob([audio], { type: mimeType }), mimeType.includes('mp4') ? 'order.mp4' : 'order.webm');
      form.append('languages[]', 'el');
      // OpenAI rejects the whole request if a keyword contains <, > or a line break.
      for (const k of keywords) {
        const clean = k.replace(/[<>\r\n]+/g, ' ').trim();
        if (clean) form.append('keywords[]', clean);
      }
      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new AiError(`transcription failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as { text?: unknown };
      return typeof body.text === 'string' ? body.text : '';
    },

    async parseOrder(text: string, menu: MenuForModel[], draft: DraftLineForModel[]): Promise<ParseOutput> {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: llmModel,
          max_completion_tokens: 800,
          response_format: { type: 'json_schema', json_schema: { name: 'order_ops', strict: true, schema: SCHEMA } },
          messages: [
            { role: 'system', content: `${SYSTEM}\n\nMENU (JSON):\n${JSON.stringify(menu)}\n\nCURRENT DRAFT (JSON):\n${JSON.stringify(draft)}` },
            { role: 'user', content: text },
          ],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new AiError(`language model failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = body.choices?.[0]?.message?.content;
      if (!content) throw new AiError('empty model output');
      try {
        return JSON.parse(content) as ParseOutput;
      } catch {
        throw new AiError('invalid JSON from model');
      }
    },
  };
}
