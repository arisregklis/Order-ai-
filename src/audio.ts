/**
 * Server-side audio length (spec 6.3 step 4). The duration declared in a file header is not
 * trusted; length is counted from the audio frames themselves.
 *
 *  - WebM/Opus: every block's Opus packet starts with a TOC byte that states its frame size and
 *    frame count (RFC 6716 section 3.1). Summing those gives the real decodable length.
 *  - MP4/AAC: every AAC frame is 1024 samples. Frames are counted from the sample tables
 *    (stsz, and trun boxes for fragmented MP4) and divided by the track's sample rate (mdhd
 *    timescale). The sample tables are what a decoder plays, so they can't claim fewer frames
 *    than are decoded. ASSUMPTION to verify with real iPhone recordings: timescale = sample rate.
 *
 * Laced WebM blocks (not produced by browser MediaRecorder) and anything unparseable are refused.
 */
export type AudioFormat = 'webm' | 'mp4';
export type AudioResult = { ok: true; format: AudioFormat; seconds: number } | { ok: false; reason: string };

export function detectFormat(b: Uint8Array): AudioFormat | null {
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'mp4';
  return null;
}

export function measureAudio(b: Uint8Array): AudioResult {
  const f = detectFormat(b);
  try {
    if (f === 'webm') return webmOpusSeconds(b);
    if (f === 'mp4') return mp4AacSeconds(b);
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'parse error' };
  }
  return { ok: false, reason: 'unsupported format' };
}

// ---------- WebM / Opus ----------

const OPUS_FRAME_MS_SILK = [10, 20, 40, 60];
const OPUS_FRAME_MS_CELT = [2.5, 5, 10, 20];

/** Duration in ms of one Opus packet, from its TOC byte. */
export function opusPacketMs(p: Uint8Array): number {
  if (p.length < 1) throw new Error('empty opus packet');
  const config = p[0] >> 3;
  const frameMs =
    config < 12 ? OPUS_FRAME_MS_SILK[config % 4] : config < 16 ? (config % 2 === 0 ? 10 : 20) : OPUS_FRAME_MS_CELT[config % 4];
  const code = p[0] & 3;
  let frames: number;
  if (code === 0) frames = 1;
  else if (code === 1 || code === 2) frames = 2;
  else {
    if (p.length < 2) throw new Error('truncated opus packet');
    frames = p[1] & 0x3f;
  }
  const ms = frames * frameMs;
  if (ms > 120) throw new Error('invalid opus packet');
  return ms;
}

function readVint(b: Uint8Array, pos: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } {
  const first = b[pos];
  if (first === undefined) throw new Error('truncated');
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8) throw new Error('bad vint');
  if (pos + len > b.length) throw new Error('truncated');
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = value === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[pos + i];
    if (b[pos + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

// Master elements we read inside; everything else is skipped by its size.
const DESCEND = new Set([0x18538067 /* Segment */, 0x1f43b675 /* Cluster */, 0xa0 /* BlockGroup */, 0x1654ae6b /* Tracks */, 0xae /* TrackEntry */]);

function webmOpusSeconds(b: Uint8Array): AudioResult {
  let pos = 0;
  let codec: string | null = null;
  let tracks = 0;
  let ms = 0;
  let blocks = 0;
  while (pos < b.length) {
    const id = readVint(b, pos, true);
    pos += id.len;
    const size = readVint(b, pos, false);
    pos += size.len;
    if (DESCEND.has(id.value)) {
      if (id.value === 0xae) tracks++;
      continue; // read children in place; sizes (often "unknown" from MediaRecorder) don't matter
    }
    if (size.unknown) throw new Error('unknown-size element');
    const end = pos + size.value;
    if (end > b.length) {
      // A recording cut mid-cluster: refuse rather than guess.
      throw new Error('truncated element');
    }
    if (id.value === 0x86) codec = new TextDecoder().decode(b.subarray(pos, end)).replace(/\0+$/, '');
    if (id.value === 0xa3 || id.value === 0xa1) {
      // SimpleBlock / Block: track vint, int16 timecode, flags, then the frame
      const track = readVint(b, pos, false);
      const flags = b[pos + track.len + 2];
      if (flags & 0x06) throw new Error('laced blocks not supported');
      const frameStart = pos + track.len + 3;
      if (frameStart >= end) throw new Error('empty block');
      ms += opusPacketMs(b.subarray(frameStart, end));
      blocks++;
    }
    pos = end;
  }
  if (codec !== 'A_OPUS') return { ok: false, reason: 'not opus' };
  if (tracks !== 1) return { ok: false, reason: 'expected one track' };
  if (blocks === 0) return { ok: false, reason: 'no audio frames' };
  return { ok: true, format: 'webm', seconds: ms / 1000 };
}

// ---------- MP4 / AAC ----------

const MP4_CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf']);

function mp4AacSeconds(b: Uint8Array): AudioResult {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let timescale = 0;
  let samples = 0;
  let audioTracks = 0;
  let sawMp4a = false;
  const walk = (start: number, end: number) => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = dv.getUint32(pos);
      const type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      let header = 8;
      if (size === 1) {
        if (pos + 16 > end) throw new Error('truncated box');
        size = dv.getUint32(pos + 8) * 2 ** 32 + dv.getUint32(pos + 12);
        header = 16;
      } else if (size === 0) size = end - pos;
      if (size < header || pos + size > end) throw new Error('bad box size');
      const body = pos + header;
      if (MP4_CONTAINERS.has(type)) walk(body, pos + size);
      else if (type === 'hdlr') {
        if (String.fromCharCode(b[body + 8], b[body + 9], b[body + 10], b[body + 11]) === 'soun') audioTracks++;
      } else if (type === 'mdhd') {
        timescale = b[body] === 1 ? dv.getUint32(body + 20) : dv.getUint32(body + 12);
      } else if (type === 'stsd') {
        if (String.fromCharCode(b[body + 12], b[body + 13], b[body + 14], b[body + 15]) === 'mp4a') sawMp4a = true;
      } else if (type === 'stsz') {
        samples += dv.getUint32(body + 8);
      } else if (type === 'trun') {
        samples += dv.getUint32(body + 4);
      }
      pos += size;
    }
  };
  walk(0, b.length);
  if (!sawMp4a) return { ok: false, reason: 'not aac' };
  if (audioTracks !== 1) return { ok: false, reason: 'expected one audio track' };
  if (!timescale || samples === 0) return { ok: false, reason: 'no audio frames' };
  return { ok: true, format: 'mp4', seconds: (samples * 1024) / timescale };
}
