import { analyzeChannels } from "../audio/autoMix";
import { detectKeyAndScale, midiToName, NOTE_NAMES } from "../dsp/musicTheory";
import { detectTempo } from "../dsp/tempo";
import type { AudioClip, Track } from "../types/studio";

/**
 * Browser-side audio analysis for the analyze_audio MCP tool.
 * Returns statistics only — PCM never leaves the tab.
 */

const round = (v: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const dbOrNull = (v: number) => (Number.isFinite(v) ? round(v, 1) : null);

export interface BandEnergy {
  band: string;
  lowHz: number;
  highHz: number;
  energyRatio: number;
  dbRelativeToTotal: number | null;
}

const BANDS: Array<[string, number, number]> = [
  ["sub", 20, 60],
  ["bass", 60, 250],
  ["lowMid", 250, 500],
  ["mid", 500, 2000],
  ["highMid", 2000, 6000],
  ["presence", 6000, 12000],
  ["air", 12000, 20000],
];

/** Iterative radix-2 FFT magnitude-squared accumulation over windowed frames. */
export function bandEnergies(
  channels: Float32Array[],
  sampleRate: number,
): BandEnergy[] {
  const size = 4096;
  const hop = 2048;
  const mono = mixMono(channels);
  const power = new Float64Array(size / 2);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let frames = 0;
  // Cap work for very long clips: at most ~600 frames, evenly strided.
  const totalFrames = Math.max(0, Math.floor((mono.length - size) / hop) + 1);
  const stride = Math.max(1, Math.ceil(totalFrames / 600));
  for (let f = 0; f < totalFrames; f += stride) {
    const off = f * hop;
    for (let i = 0; i < size; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
      re[i] = (mono[off + i] ?? 0) * w;
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < size / 2; k++) {
      power[k] += re[k] * re[k] + im[k] * im[k];
    }
    frames++;
  }
  if (frames === 0) {
    return BANDS.map(([band, lowHz, highHz]) => ({
      band,
      lowHz,
      highHz,
      energyRatio: 0,
      dbRelativeToTotal: null,
    }));
  }
  const binHz = sampleRate / size;
  let total = 0;
  for (let k = 1; k < size / 2; k++) total += power[k];
  return BANDS.map(([band, lowHz, highHz]) => {
    let e = 0;
    const k0 = Math.max(1, Math.floor(lowHz / binHz));
    const k1 = Math.min(size / 2 - 1, Math.ceil(highHz / binHz));
    for (let k = k0; k <= k1; k++) e += power[k];
    const ratio = total > 0 ? e / total : 0;
    return {
      band,
      lowHz,
      highHz,
      energyRatio: round(ratio, 4),
      dbRelativeToTotal: ratio > 0 ? round(10 * Math.log10(ratio), 1) : null,
    };
  });
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
}

export function mixMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const len = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(len);
  for (const ch of channels) {
    for (let i = 0; i < len; i++) out[i] += ch[i] / channels.length;
  }
  return out;
}

export function analyzeClipAudio(
  track: Track,
  clip: AudioClip,
  source: "raw" | "processed",
): Record<string, unknown> {
  const channels =
    source === "processed" && clip.processedChannels
      ? clip.processedChannels
      : clip.rawChannels;
  const stats = analyzeChannels(channels);
  const mono = mixMono(channels);
  let silent = 0;
  let clipped = 0;
  for (let i = 0; i < mono.length; i++) {
    const a = Math.abs(mono[i]);
    if (a < 0.001) silent++;
    if (a >= 0.999) clipped++;
  }
  const n = Math.max(1, mono.length);

  let pitch: Record<string, unknown> | null = null;
  let key: Record<string, unknown> | null = null;
  if (clip.analysis && clip.blobs.length > 0) {
    const frames = clip.analysis.frames;
    const voiced = frames.filter((f) => f.voiced).length;
    const devs = clip.blobs.map((b) => ({
      blob: b,
      centsFromTarget: (b.rawMidi - b.targetMidi) * 100,
      centsFromNearest: (b.rawMidi - Math.round(b.rawMidi)) * 100,
    }));
    const abs = devs.map((d) => Math.abs(d.centsFromTarget)).sort((a, b) => a - b);
    const mean = abs.reduce((s, v) => s + v, 0) / abs.length;
    const median = abs[Math.floor(abs.length / 2)];
    const within25 = abs.filter((v) => v <= 25).length / abs.length;
    const worst = [...devs]
      .sort((a, b) => Math.abs(b.centsFromTarget) - Math.abs(a.centsFromTarget))
      .slice(0, 5)
      .map((d) => ({
        blobId: d.blob.id,
        startTime: round(d.blob.startTime, 3),
        endTime: round(d.blob.endTime, 3),
        rawMidi: round(d.blob.rawMidi, 2),
        rawNote: midiToName(d.blob.rawMidi),
        targetMidi: d.blob.targetMidi,
        centsFromTarget: Math.round(d.centsFromTarget),
      }));
    pitch = {
      noteCount: clip.blobs.length,
      voicedFrameRatio: frames.length ? round(voiced / frames.length, 3) : 0,
      meanAbsCentsFromTarget: Math.round(mean),
      medianAbsCentsFromTarget: Math.round(median),
      maxAbsCentsFromTarget: Math.round(abs[abs.length - 1]),
      ratioWithin25Cents: round(within25, 3),
      worstNotes: worst,
    };
    const detected = detectKeyAndScale(frames, clip.blobs);
    key = {
      keyRoot: detected.keyRoot,
      rootName: NOTE_NAMES[detected.keyRoot],
      scale: detected.scale,
      confidence: round(detected.confidence, 3),
      trackKeyRoot: track.pitch.keyRoot,
      trackScale: track.pitch.scale,
    };
  }

  const tempo = detectTempo(clip.rawChannels, clip.sampleRate);

  return {
    trackId: track.id,
    trackName: track.name,
    clipId: clip.id,
    clipName: clip.name,
    source: source === "processed" && clip.processedChannels ? "processed" : "raw",
    durationSec: round(clip.totalDuration, 3),
    sampleRate: clip.sampleRate,
    channels: channels.length,
    peakDb: dbOrNull(stats.peakDb),
    rmsDb: dbOrNull(stats.rmsDb),
    crestDb:
      Number.isFinite(stats.peakDb) && Number.isFinite(stats.rmsDb)
        ? round(stats.peakDb - stats.rmsDb, 1)
        : null,
    silenceRatio: round(silent / n, 4),
    clippingRatio: round(clipped / n, 6),
    bandEnergy: bandEnergies(channels, clip.sampleRate),
    pitch,
    key,
    tempo: tempo
      ? { bpm: tempo.bpm, confidence: round(tempo.confidence, 3) }
      : null,
  };
}
