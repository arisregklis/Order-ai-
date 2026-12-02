export interface Env {
  DB: D1Database;
  /** "fake" (default, no network), "openai" or "gemini". */
  AI_PROVIDER?: string;
  OPENAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Gemini model used for both transcription and order parsing. */
  GEMINI_MODEL?: string;
  STT_MODEL?: string;
  LLM_MODEL?: string;
  /**
   * TODO(launch blocker): staff access control is undecided (spec sections 7, 10, 15).
   * Staff routes refuse every request unless this is exactly "dev-open" AND the request
   * comes to localhost. Never set it in a deployed environment.
   */
  STAFF_ACCESS_MODE?: string;
  /** Fake transcriber output for local development. */
  FAKE_TRANSCRIPT?: string;
  STAFF_OFFLINE_SEC?: string;
  MAX_AUDIO_BYTES?: string;
  MAX_AUDIO_SECONDS?: string;
  MAX_VOICE_CALLS_PER_DAY?: string;
  MAX_OPEN_ORDERS_PER_TABLE?: string;
  MAX_LINES_PER_DRAFT?: string;
  ACCEPT_TIMEOUT_SEC?: string;
  UNANSWERED_CLOSE_SEC?: string;
  DRAFT_TTL_MIN?: string;
  DRAFT_KEEP_HOURS?: string;
  TRANSCRIPT_RETENTION_DAYS?: string;
}

export interface Config {
  staffOfflineSec: number;
  maxAudioBytes: number;
  maxAudioSeconds: number;
  maxVoiceCallsPerDay: number;
  maxOpenOrdersPerTable: number;
  maxLinesPerDraft: number;
  acceptTimeoutSec: number;
  unansweredCloseSec: number;
  draftTtlMin: number;
  draftKeepHours: number;
  transcriptRetentionDays: number;
  /** Heartbeat is written at most this often (review finding 8). */
  heartbeatWriteSec: number;
}

function num(v: string | undefined, d: number): number {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}

export function loadConfig(env: Env): Config {
  return {
    staffOfflineSec: num(env.STAFF_OFFLINE_SEC, 30),
    maxAudioBytes: num(env.MAX_AUDIO_BYTES, 524288),
    maxAudioSeconds: num(env.MAX_AUDIO_SECONDS, 20),
    maxVoiceCallsPerDay: num(env.MAX_VOICE_CALLS_PER_DAY, 300),
    maxOpenOrdersPerTable: num(env.MAX_OPEN_ORDERS_PER_TABLE, 3),
    maxLinesPerDraft: num(env.MAX_LINES_PER_DRAFT, 20),
    acceptTimeoutSec: num(env.ACCEPT_TIMEOUT_SEC, 180),
    unansweredCloseSec: num(env.UNANSWERED_CLOSE_SEC, 900),
    draftTtlMin: num(env.DRAFT_TTL_MIN, 15),
    draftKeepHours: num(env.DRAFT_KEEP_HOURS, 24),
    transcriptRetentionDays: num(env.TRANSCRIPT_RETENTION_DAYS, 30),
    heartbeatWriteSec: 10,
  };
}
