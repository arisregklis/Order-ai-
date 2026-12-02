import { describe, expect, it } from 'vitest';
import { measureAudio, opusPacketMs } from '../src/audio';
import { webmOpus } from './helpers';

function box(type: string, payload: number[]): number[] {
  const size = payload.length + 8;
  return [(size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, ...Array.from(type, (c) => c.charCodeAt(0)), ...payload];
}
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** Minimal non-fragmented MP4 with one AAC track of `frames` frames at 16 kHz. */
function mp4Aac(frames: number, timescale = 16000): Uint8Array {
  const mdhd = box('mdhd', [0, 0, 0, 0, ...u32(0), ...u32(0), ...u32(timescale), ...u32(1), 0, 0, 0, 0]); // duration header says 1 tick: not trusted
  const hdlr = box('hdlr', [0, 0, 0, 0, ...u32(0), ...Array.from('soun', (c) => c.charCodeAt(0)), ...u32(0), ...u32(0), ...u32(0), 0]);
  const stsd = box('stsd', [0, 0, 0, 0, ...u32(1), ...box('mp4a', new Array(28).fill(0))]);
  const stsz = box('stsz', [0, 0, 0, 0, ...u32(0), ...u32(frames)]);
  const stbl = box('stbl', [...stsd, ...stsz]);
  const moov = box('moov', box('trak', box('mdia', [...mdhd, ...hdlr, ...box('minf', stbl)])));
  return new Uint8Array([...box('ftyp', Array.from('M4A ', (c) => c.charCodeAt(0))), ...moov, ...box('mdat', [1, 2, 3])]);
}

describe('audio length measured from frames', () => {
  it('sums Opus packet durations in WebM, with unknown-size Segment/Cluster', () => {
    const r = measureAudio(webmOpus(5));
    expect(r).toEqual({ ok: true, format: 'webm', seconds: 5 });
  });

  it('reads Opus TOC bytes (frame size and count)', () => {
    expect(opusPacketMs(new Uint8Array([0xf8]))).toBe(20); // CELT 20 ms, 1 frame
    expect(opusPacketMs(new Uint8Array([0xf9]))).toBe(40); // 2 frames
    expect(opusPacketMs(new Uint8Array([0x1b, 0x02]))).toBe(120); // SILK 60 ms ×2 (code 3)
    expect(() => opusPacketMs(new Uint8Array([0x1b, 0x03]))).toThrow(); // 180 ms is invalid
  });

  it('refuses non-Opus WebM and garbage', () => {
    expect(measureAudio(webmOpus(2, { codec: 'A_VORBIS' })).ok).toBe(false);
    expect(measureAudio(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])).ok).toBe(false);
    const cut = webmOpus(2);
    expect(measureAudio(cut.subarray(0, cut.length - 3)).ok).toBe(false);
  });

  it('counts AAC frames in MP4 and ignores the header duration', () => {
    const r = measureAudio(mp4Aac(16000 / 1024 * 30)); // ≈ 30 s
    expect(r.ok && r.format === 'mp4' && Math.round(r.seconds)).toBe(30);
  });
});
