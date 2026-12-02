/**
 * End-of-speech detector for the customer page: decides from a stream of loudness readings
 * when the customer has finished speaking, so recording stops without a tap.
 *
 * Energy based with an adaptive noise floor (no model, no dependency): good enough for a phone
 * held close to the mouth, where the speaker is much louder than café background noise.
 *
 * This function is ALSO sent to the browser as source text (see src/pages.ts, via toString()),
 * so it must stay self-contained: no imports, no references to anything outside its body.
 */
export interface VadOptions {
  /** Stop after this much continuous silence once speech was heard. */
  silenceMs?: number;
  /** Stop without uploading if no speech started within this time. */
  noSpeechMs?: number;
  /** Hard limit on recording length. */
  maxMs?: number;
  /** Loudness above the noise floor that counts as speech. */
  speechAboveFloorDb?: number;
  /** Lower margin used to decide speech has ended (hysteresis). */
  releaseAboveFloorDb?: number;
  /** Continuous loud time needed to count as speech; shorter blips (cups, knocks) are ignored. */
  minSpeechMs?: number;
  /** Time at the start used to measure background noise. */
  calibrationMs?: number;
  /** Anything quieter than this is never speech, however quiet the room. */
  absoluteMinSpeechDb?: number;
}

export type VadReason = 'silence' | 'no_speech' | 'max';

export interface VadState {
  /** True when recording should stop now. */
  stop: boolean;
  reason: VadReason | null;
  /** Speech has been heard at some point in this recording. */
  heardSpeech: boolean;
  /** The current reading counts as speech. */
  speaking: boolean;
  /** 0..1 for a level meter (relative to the noise floor). */
  meter: number;
  floorDb: number;
}

export interface Vad {
  /** Feed one reading: RMS amplitude of the latest audio frame (0..1) and ms since start. */
  push(rms: number, tMs: number): VadState;
}

export function createVad(options?: VadOptions): Vad {
  const o = options || {};
  const silenceMs = o.silenceMs ?? 1200;
  const noSpeechMs = o.noSpeechMs ?? 5000;
  const maxMs = o.maxMs ?? 20000;
  const onDb = o.speechAboveFloorDb ?? 12;
  const offDb = o.releaseAboveFloorDb ?? 6;
  const minSpeechMs = o.minSpeechMs ?? 200;
  const calibrationMs = o.calibrationMs ?? 300;
  const absMinDb = o.absoluteMinSpeechDb ?? -50;

  let floorDb = -60;
  let calSum = 0;
  let calCount = 0;
  let loudSince = -1;
  let quietSince = -1;
  let heardSpeech = false;
  let speaking = false;
  let lastT = 0;
  let done = false;
  let doneReason: VadReason | null = null;

  return {
    push(rms: number, tMs: number): VadState {
      const t = Math.max(tMs, lastT);
      lastT = t;
      const db = 20 * Math.log10(Math.max(rms, 1e-6));

      if (!done) {
        if (t < calibrationMs) {
          // Measure the room first; treat nothing as speech yet.
          calSum += db;
          calCount += 1;
          floorDb = Math.min(-25, Math.max(-80, calSum / calCount));
        } else {
          const onLevel = Math.max(floorDb + onDb, absMinDb);
          const offLevel = Math.max(floorDb + offDb, absMinDb - (onDb - offDb));
          const loud = db >= (speaking ? offLevel : onLevel);

          if (loud) {
            quietSince = -1;
            if (loudSince < 0) loudSince = t;
            if (t - loudSince >= minSpeechMs) {
              speaking = true;
              heardSpeech = true;
            }
          } else {
            loudSince = -1;
            speaking = false;
            if (quietSince < 0) quietSince = t;
            // Track background noise only while nobody is speaking: fall fast, rise slowly.
            const a = db < floorDb ? 0.3 : 0.02;
            floorDb = Math.min(-25, Math.max(-80, floorDb + a * (db - floorDb)));
          }

          if (heardSpeech && !speaking && quietSince >= 0 && t - quietSince >= silenceMs) {
            done = true;
            doneReason = 'silence';
          } else if (!heardSpeech && t >= noSpeechMs) {
            done = true;
            doneReason = 'no_speech';
          }
        }
        if (!done && t >= maxMs) {
          done = true;
          doneReason = 'max';
        }
      }

      const meter = Math.min(1, Math.max(0, (db - floorDb) / 30));
      return { stop: done, reason: doneReason, heardSpeech, speaking, meter, floorDb };
    },
  };
}
