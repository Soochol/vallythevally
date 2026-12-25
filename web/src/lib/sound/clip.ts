export interface SoundClip {
  readonly buffer: AudioBuffer;
  readonly startSec: number;
  readonly endSec: number;
  readonly peak: number;
  readonly gain: number;
}

export const MAX_CLIP_SEC = 5;
export const BIG_TRADE_CLIP_SEC = 0.5;

const SILENCE_OF_PEAK = 0.012;
const TARGET_RMS = 0.13;
const TARGET_PEAK = 0.5;
const RMS_WINDOW_SEC = 0.05;
const WAVE_HEIGHT = 32;
const WAVE_BAR_PITCH = 4;
const WAVE_BAR_WIDTH = 2.4;
const WAVE_MIN_BAR = 1.2;
const WAVE_MAX_BAR = 28;
const SAMPLES_PER_BAR = 200;

function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak;
}

function evenGainOf(samples: Float32Array, sampleRate: number, peak: number, fromSec: number, toSec: number): number {
  const windowSize = Math.max(1, Math.floor(sampleRate * RMS_WINDOW_SEC));
  const until = Math.min(samples.length, Math.ceil(toSec * sampleRate));
  let loudest = 0;
  for (let from = Math.floor(fromSec * sampleRate); from < until; from += windowSize) {
    let sum = 0;
    for (let i = from; i < Math.min(from + windowSize, until); i++) sum += samples[i]! ** 2;
    loudest = Math.max(loudest, Math.sqrt(sum / windowSize));
  }
  return loudest === 0 ? 0 : Math.min(TARGET_RMS / loudest, TARGET_PEAK / peak);
}

export function clipOf(buffer: AudioBuffer): SoundClip | null {
  const samples = buffer.getChannelData(0);
  const peak = peakOf(samples);
  if (peak === 0) return null;
  const threshold = peak * SILENCE_OF_PEAK;
  let first = 0;
  let last = samples.length - 1;
  while (first < last && Math.abs(samples[first]!) < threshold) first++;
  while (last > first && Math.abs(samples[last]!) < threshold) last--;
  const startSec = first / buffer.sampleRate;
  return cutClip({ buffer, startSec, endSec: 0, peak, gain: 0 }, startSec, (last + 1) / buffer.sampleRate);
}

export function cutClip(clip: SoundClip, startSec: number, endSec: number): SoundClip {
  return { ...clip, startSec, endSec, gain: evenGainOf(clip.buffer.getChannelData(0), clip.buffer.sampleRate, clip.peak, startSec, endSec) };
}

export const clipSeconds = (clip: SoundClip): number => clip.endSec - clip.startSec;

export function waveWidth(bars: number): number {
  return bars * WAVE_BAR_PITCH;
}

export function wavePath(clip: SoundClip, fromSec: number, toSec: number, bars: number): string {
  const samples = clip.buffer.getChannelData(0);
  const from = Math.floor(fromSec * clip.buffer.sampleRate);
  const span = (toSec - fromSec) * clip.buffer.sampleRate;
  let path = "";
  for (let bar = 0; bar < bars; bar++) {
    const start = Math.floor(from + (span * bar) / bars);
    const end = Math.min(samples.length, Math.floor(from + (span * (bar + 1)) / bars));
    const stride = Math.max(1, Math.floor((end - start) / SAMPLES_PER_BAR));
    let loudest = 0;
    for (let i = start; i < end; i += stride) loudest = Math.max(loudest, Math.abs(samples[i]!));
    const height = Math.max(WAVE_MIN_BAR, Math.sqrt(loudest / clip.peak) * WAVE_MAX_BAR);
    path += `M${(bar * WAVE_BAR_PITCH + 0.7).toFixed(1)} ${((WAVE_HEIGHT - height) / 2).toFixed(1)}h${WAVE_BAR_WIDTH}v${height.toFixed(1)}h-${WAVE_BAR_WIDTH}z`;
  }
  return path;
}
