import type { VoiceId } from "./voiceIds";
import type { ToneStep } from "./tonePlayer";

export type VoiceDirection = "up" | "down";

type Overtone = readonly [ratio: number, level: number, length: number];

const SAMPLE_RATE = 44_100;
const RENDER_SEC = 2.8;
const ECHO_SEC = 0.9;
const ECHO_LEVEL = 0.14;
const ECHO_DECAY = 3.6;
const LEAD_SEC = 0.02;
const ATTACK_SEC = 0.004;
const SILENT = 0.0001;

const PURE: readonly Overtone[] = [[1, 1, 1]];
const GLASS: readonly Overtone[] = [[1, 1, 1], [2.76, 0.3, 0.5], [5.4, 0.09, 0.25]];
const WOOD: readonly Overtone[] = [[1, 1, 1], [3.98, 0.28, 0.3], [9.2, 0.06, 0.12]];
const BELL: readonly Overtone[] = [[0.5, 0.35, 1.2], [1, 1, 1], [1.19, 0.3, 0.7], [1.5, 0.22, 0.6], [2, 0.4, 0.5], [2.74, 0.18, 0.35]];
const STRING: readonly Overtone[] = [[1, 1, 1], [2, 0.5, 0.75], [3, 0.28, 0.55], [4, 0.15, 0.4], [5, 0.09, 0.3]];

interface HitOptions {
  readonly type?: OscillatorType;
  readonly bendFrom?: number;
}

class VoiceBench {
  private readonly dry: GainNode;
  private readonly wet: GainNode;

  constructor(private readonly ctx: OfflineAudioContext) {
    this.dry = ctx.createGain();
    this.dry.connect(ctx.destination);
    this.wet = ctx.createGain();
    this.wet.gain.value = ECHO_LEVEL;
    const echo = ctx.createConvolver();
    echo.buffer = this.echoRoom();
    this.wet.connect(echo).connect(this.dry);
  }

  private echoRoom(): AudioBuffer {
    const length = Math.floor(SAMPLE_RATE * ECHO_SEC);
    const room = this.ctx.createBuffer(1, length, SAMPLE_RATE);
    const samples = room.getChannelData(0);
    for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** ECHO_DECAY;
    return room;
  }

  private ring(oscillator: OscillatorNode, envelope: GainNode, at: number, length: number): void {
    oscillator.connect(envelope);
    envelope.connect(this.dry);
    envelope.connect(this.wet);
    oscillator.start(at);
    oscillator.stop(at + length + LEAD_SEC);
  }

  hit(atSec: number, frequency: number, level: number, lengthSec: number, overtones: readonly Overtone[], { type = "sine", bendFrom }: HitOptions = {}): void {
    const at = LEAD_SEC + atSec;
    for (const [ratio, share, span] of overtones) {
      const oscillator = this.ctx.createOscillator();
      const envelope = this.ctx.createGain();
      const length = lengthSec * span;
      oscillator.type = type;
      if (bendFrom === undefined) {
        oscillator.frequency.value = frequency * ratio;
      } else {
        oscillator.frequency.setValueAtTime(frequency * ratio * bendFrom, at);
        oscillator.frequency.exponentialRampToValueAtTime(frequency * ratio, at + 0.07);
      }
      envelope.gain.setValueAtTime(SILENT, at);
      envelope.gain.exponentialRampToValueAtTime(level * share, at + ATTACK_SEC);
      envelope.gain.exponentialRampToValueAtTime(SILENT, at + length);
      this.ring(oscillator, envelope, at, length);
    }
  }

  run(up: boolean, notes: readonly number[], gapSec: number, level: number, lengthSec: number, overtones: readonly Overtone[], options?: HitOptions): void {
    (up ? notes : [...notes].reverse()).forEach((note, index) => this.hit(index * gapSec, note, level, lengthSec, overtones, options));
  }

  glide(atSec: number, from: number, to: number, lengthSec: number, level: number): void {
    const at = LEAD_SEC + atSec;
    const oscillator = this.ctx.createOscillator();
    const envelope = this.ctx.createGain();
    oscillator.frequency.setValueAtTime(from, at);
    oscillator.frequency.exponentialRampToValueAtTime(to, at + lengthSec * 0.8);
    envelope.gain.setValueAtTime(SILENT, at);
    envelope.gain.exponentialRampToValueAtTime(level, at + 0.03);
    envelope.gain.setValueAtTime(level, at + lengthSec * 0.65);
    envelope.gain.exponentialRampToValueAtTime(SILENT, at + lengthSec);
    this.ring(oscillator, envelope, at, lengthSec);
  }

  tones(steps: readonly ToneStep[]): void {
    for (const step of steps) {
      const at = LEAD_SEC + step.delaySec;
      const oscillator = this.ctx.createOscillator();
      const envelope = this.ctx.createGain();
      oscillator.type = step.type;
      oscillator.frequency.value = step.frequency;
      envelope.gain.setValueAtTime(SILENT, at);
      envelope.gain.linearRampToValueAtTime(step.gain, at + 0.005);
      envelope.gain.exponentialRampToValueAtTime(SILENT, at + step.durationSec);
      oscillator.connect(envelope).connect(this.dry);
      oscillator.start(at);
      oscillator.stop(at + step.durationSec);
    }
  }
}

const RECIPES: Readonly<Record<VoiceId, (bench: VoiceBench, up: boolean) => void>> = {
  glass: (b, up) => {
    const [first, second] = up ? [659.25, 987.77] as const : [987.77, 659.25] as const;
    b.hit(0, first, 0.24, 0.9, GLASS);
    b.hit(0.13, second, 0.28, 1.5, GLASS);
  },
  bell: (b, up) => b.hit(0, up ? 587.33 : 440, 0.26, 2.2, BELL),
  crystal: (b, up) => b.run(up, [1318.51, 1760, 2637.02], 0.07, 0.2, 1, [[1, 1, 1], [2.01, 0.25, 0.7], [3.9, 0.12, 0.3]]),
  box: (b, up) => b.run(up, [1046.5, 1318.51, 1567.98, 2093], 0.11, 0.2, 0.75, [[1, 1, 1], [3, 0.25, 0.3], [6.3, 0.08, 0.12]]),
  xylo: (b, up) => b.run(up, [783.99, 1046.5, 1318.51], 0.085, 0.26, 0.24, [[1, 1, 1], [3, 0.4, 0.5], [6, 0.1, 0.2]]),
  wood: (b, up) => b.run(up, [392, 523.25, 783.99], 0.095, 0.34, 0.42, WOOD),
  marimba: (b, up) => b.run(up, [261.63, 392], 0.16, 0.34, 0.8, [[1, 1, 1], [4, 0.2, 0.2]]),
  drop: (b, up) => {
    const bendFrom = up ? 0.55 : 1.6;
    const [first, second] = up ? [520, 780] as const : [780, 520] as const;
    b.hit(0, first, 0.34, 0.2, PURE, { bendFrom });
    b.hit(0.14, second, 0.36, 0.3, PURE, { bendFrom });
  },
  harp: (b, up) => b.run(up, [392, 493.88, 587.33, 783.99, 987.77], 0.055, 0.17, 1.1, [[1, 1, 1], [2, 0.35, 0.6], [3, 0.15, 0.4]]),
  kalimba: (b, up) => b.run(up, [587.33, 880], 0.14, 0.3, 0.9, [[1, 1, 1], [2.9, 0.12, 0.15], [5.6, 0.2, 0.06]]),
  beep: (b, up) => {
    const [low, high] = up ? [740, 988] as const : [988, 740] as const;
    b.hit(0, low, 0.1, 0.11, PURE, { type: "square" });
    b.hit(0.15, low, 0.1, 0.11, PURE, { type: "square" });
    b.hit(0.3, high, 0.11, 0.2, PURE, { type: "square" });
  },
  pop: (b, up) => b.hit(0, up ? 640 : 360, 0.4, 0.12, PURE, { bendFrom: up ? 0.5 : 1.9 }),
  click: (b, up) => b.run(up, [1500, 2300], 0.075, 0.3, 0.035, [[1, 1, 1], [2.3, 0.5, 0.6]]),
  call: (b, up) => b.run(up, [523.25, 659.25], 0.28, 0.26, 1.1, [[1, 1, 1], [2, 0.3, 0.6], [4, 0.1, 0.3]]),
  radar: (b, up) => [0.3, 0.11, 0.04].forEach((level, index) => b.hit(index * 0.32, up ? 1180 : 740, level, 0.75, PURE)),
  gong: (b, up) => b.hit(0, up ? 196 : 146.83, 0.32, 2.4, [[1, 1, 1], [1.48, 0.5, 0.8], [2.1, 0.4, 0.6], [2.76, 0.3, 0.45], [3.9, 0.18, 0.3], [5.2, 0.1, 0.2]]),
  piano: (b, up) => b.run(up, [523.25, 783.99], 0.15, 0.2, 1.3, STRING),
  chord: (b, up) => (up ? [523.25, 659.25, 783.99] : [440, 523.25, 659.25]).forEach((note, index) => b.hit(index * 0.012, note, 0.14, 1.2, [[1, 1, 1], [2, 0.3, 0.6]], { type: "triangle" })),
  coin: (b, up) => {
    const [first, second] = up ? [987.77, 1318.51] as const : [1318.51, 987.77] as const;
    b.hit(0, first, 0.1, 0.09, PURE, { type: "square" });
    b.hit(0.08, second, 0.1, 0.5, PURE, { type: "square" });
  },
  whistle: (b, up) => {
    if (up) {
      b.glide(0, 1100, 1500, 0.16, 0.2);
      b.glide(0.18, 1300, 2100, 0.3, 0.2);
    } else {
      b.glide(0, 2100, 1500, 0.16, 0.2);
      b.glide(0.18, 1700, 1000, 0.3, 0.2);
    }
  },
};

function render(perform: (bench: VoiceBench) => void): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(1, SAMPLE_RATE * RENDER_SEC, SAMPLE_RATE);
  perform(new VoiceBench(ctx));
  return ctx.startRendering();
}

export const renderVoice = (voice: VoiceId, direction: VoiceDirection): Promise<AudioBuffer> => render((bench) => RECIPES[voice](bench, direction === "up"));

export const renderTones = (steps: readonly ToneStep[]): Promise<AudioBuffer> => render((bench) => bench.tones(steps));
