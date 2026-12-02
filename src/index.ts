import { createFakeAi } from './ai/fake';
import { createGeminiAi } from './ai/gemini';
import { createOpenAi } from './ai/openai';
import type { AiServices } from './ai/types';
import { handleRequest } from './app';
import { runScheduled } from './cron';
import { loadConfig, type Env } from './env';

function aiFor(env: Env): AiServices {
  if (env.AI_PROVIDER === 'openai') {
    if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
    return createOpenAi(env.OPENAI_API_KEY, env.STT_MODEL || 'gpt-transcribe', env.LLM_MODEL || 'gpt-6-luna');
  }
  if (env.AI_PROVIDER === 'gemini') {
    if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
    return createGeminiAi(env.GEMINI_API_KEY, env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
  }
  if (env.AI_PROVIDER && env.AI_PROVIDER !== 'fake') {
    throw new Error(`Unknown AI_PROVIDER "${env.AI_PROVIDER}": use fake, openai or gemini`);
  }
  return createFakeAi(env.FAKE_TRANSCRIPT || undefined);
}

/**
 * Sets the AI up only when a voice order first uses it, so a missing or wrong key breaks voice
 * alone (the customer gets ai_failed and can still tap to order) instead of every page.
 */
export function lazyAi(make: () => AiServices): AiServices {
  let ai: AiServices | undefined;
  const get = () => (ai ??= make());
  return {
    transcribe: async (...a) => get().transcribe(...a),
    parseOrder: async (...a) => get().parseOrder(...a),
  };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env, { ai: lazyAi(() => aiFor(env)) });
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await runScheduled(env.DB, loadConfig(env), new Date());
  },
} satisfies ExportedHandler<Env>;
