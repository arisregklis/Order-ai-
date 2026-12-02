import { describe, expect, it } from 'vitest';
import { createVad, type VadOptions, type VadState } from '../src/vad';

const FRAME = 50; // ms between readings, as on the page
const QUIET = 0.002; // about -54 dB: quiet room
const CAFE = 0.01; // about -40 dB: café background
const VOICE = 0.1; // about -20 dB: customer speaking into the phone

/** Runs a timeline of [durationMs, rms] segments; returns the first stopping state and its time. */
function run(segments: [number, number][], opts?: VadOptions): { state: VadState; t: number } {
  const vad = createVad(opts);
  let t = 0;
  let last: VadState | null = null;
  for (const [dur, rms] of segments) {
    for (let end = t + dur; t < end; t += FRAME) {
      last = vad.push(rms, t);
      if (last.stop) return { state: last, t };
    }
  }
  return { state: last as VadState, t };
}

describe('end-of-speech detector', () => {
  it('stops about 1.2 s after the customer stops speaking', () => {
    const { state, t } = run([[500, QUIET], [2000, VOICE], [3000, QUIET]]);
    expect(state.stop).toBe(true);
    expect(state.reason).toBe('silence');
    expect(state.heardSpeech).toBe(true);
    expect(t).toBeGreaterThanOrEqual(2500 + 1200);
    expect(t).toBeLessThan(2500 + 1500);
  });

  it('does not stop during short pauses between words', () => {
    const { state, t } = run([[400, QUIET], [1000, VOICE], [600, QUIET], [1000, VOICE], [700, QUIET], [800, VOICE], [3000, QUIET]]);
    expect(state.reason).toBe('silence');
    expect(t).toBeGreaterThanOrEqual(4500 + 1200); // only after the final pause
  });

  it('stops without speech after 5 s, so nothing is uploaded', () => {
    const { state, t } = run([[8000, QUIET]]);
    expect(state.stop).toBe(true);
    expect(state.reason).toBe('no_speech');
    expect(state.heardSpeech).toBe(false);
    expect(t).toBe(5000);
  });

  it('ignores short blips such as a cup on a saucer', () => {
    const { state } = run([[500, QUIET], [100, VOICE], [800, QUIET], [100, VOICE], [5000, QUIET]]);
    expect(state.reason).toBe('no_speech');
  });

  it('adapts to steady café noise and still detects the voice', () => {
    const { state, t } = run([[1500, CAFE], [2000, VOICE], [3000, CAFE]]);
    expect(state.reason).toBe('silence');
    expect(t).toBeGreaterThanOrEqual(3500 + 1200);
    expect(t).toBeLessThan(3500 + 1500);
  });

  it('does not treat steady café noise alone as speech', () => {
    expect(run([[8000, CAFE]]).state.reason).toBe('no_speech');
  });

  it('enforces the 20 s hard limit even while still speaking', () => {
    const { state, t } = run([[300, QUIET], [30000, VOICE]]);
    expect(state.reason).toBe('max');
    expect(t).toBe(20000);
  });

  it('keeps reporting the same stop once stopped', () => {
    const vad = createVad({ noSpeechMs: 1000 });
    let s: VadState | null = null;
    for (let t = 0; t <= 1000; t += FRAME) s = vad.push(QUIET, t);
    expect(s?.reason).toBe('no_speech');
    expect(vad.push(VOICE, 1100)).toMatchObject({ stop: true, reason: 'no_speech' });
  });

  it('respects a custom silence time', () => {
    const { t } = run([[400, QUIET], [1000, VOICE], [3000, QUIET]], { silenceMs: 2000 });
    expect(t).toBeGreaterThanOrEqual(1400 + 2000);
  });

  it('gives a 0..1 meter value', () => {
    const vad = createVad();
    for (let t = 0; t < 400; t += FRAME) vad.push(QUIET, t);
    expect(vad.push(VOICE, 400).meter).toBeGreaterThan(0.5);
    expect(vad.push(0, 450).meter).toBe(0);
  });
});
