export interface ToneStep {
  readonly frequency: number;
  readonly delaySec: number;
  readonly durationSec: number;
  readonly gain: number;
  readonly type: OscillatorType;
}

export interface TonePlayOptions {
  readonly requireRunning?: boolean;
  readonly maxBacklogSec?: number;
}

export interface TonePlayer {
  prime(): void;
  play(steps: readonly ToneStep[], options?: TonePlayOptions): boolean;
  dropBacklog(): void;
  isRunning(): boolean;
  lastPlayedAt(): number;
}

const ATTACK_SEC = 0.005;
const MIN_GAIN = 0.0001;
const GAP_SEC = 0.025;
const MAX_QUEUE_SEC = 0.25;

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

export function defaultAudioContext(): AudioContext | null {
  const host = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  const Ctor = host.AudioContext ?? host.webkitAudioContext;
  if (typeof Ctor !== "function") return null;
  try {
    return new Ctor({ latencyHint: "interactive" });
  } catch {
    try {
      return new Ctor();
    } catch {
      return null;
    }
  }
}

let sharedContext: AudioContext | null = null;
const audioRunningListeners = new Set<() => void>();
const observedContexts = new WeakSet<AudioContext>();

function notifyAudioRunning(): void {
  for (const listener of audioRunningListeners) listener();
}

function observeAudioContext(ctx: AudioContext): void {
  if (observedContexts.has(ctx)) return;
  observedContexts.add(ctx);
  if (typeof ctx.addEventListener === "function") {
    ctx.addEventListener("statechange", notifyAudioRunning);
  }
}

export function peekSharedAudioContext(): AudioContext | null {
  return sharedContext !== null && sharedContext.state !== "closed" ? sharedContext : null;
}

export function isSharedAudioRunning(): boolean {
  const ctx = peekSharedAudioContext();
  return ctx !== null && ctx.state === "running";
}

export function subscribeAudioRunning(listener: () => void): () => void {
  audioRunningListeners.add(listener);
  return () => {
    audioRunningListeners.delete(listener);
  };
}

export function sharedAudioContext(): AudioContext | null {
  const existing = peekSharedAudioContext();
  if (existing !== null) return existing;
  sharedContext = defaultAudioContext();
  if (sharedContext !== null) {
    observeAudioContext(sharedContext);
    notifyAudioRunning();
  }
  return sharedContext;
}

export function createTonePlayer(
  createContext?: () => AudioContext | null,
  nowMs: () => number = Date.now,
): TonePlayer {
  const useShared = createContext === undefined;
  let localContext: AudioContext | null = null;
  let nextStart = 0;
  let playedAt = Number.NEGATIVE_INFINITY;
  const scheduledStarts = new Map<OscillatorNode, number>();

  const peek = (): AudioContext | null => {
    const ctx = useShared ? peekSharedAudioContext() : localContext;
    return ctx !== null && ctx.state !== "closed" ? ctx : null;
  };

  const obtain = (): AudioContext | null => {
    const existing = peek();
    if (existing !== null) return existing;
    nextStart = 0;
    scheduledStarts.clear();
    try {
      const created = useShared ? sharedAudioContext() : createContext();
      if (!useShared) localContext = created;
      return created;
    } catch {
      if (!useShared) localContext = null;
      return null;
    }
  };

  return {
    isRunning(): boolean {
      const ctx = peek();
      return ctx !== null && ctx.state === "running";
    },
    lastPlayedAt(): number {
      return playedAt;
    },
    prime(): void {
      try {
        const ctx = obtain();
        if (ctx !== null && ctx.state === "suspended") {
          void Promise.resolve(ctx.resume()).then(
            () => {
              if (useShared) notifyAudioRunning();
            },
            () => {},
          );
        }
      } catch {
        return;
      }
    },
    play(steps: readonly ToneStep[], options?: TonePlayOptions): boolean {
      if (steps.length === 0) return false;
      try {
        const ctx = obtain();
        if (ctx === null) return false;
        if (options?.requireRunning) {
          if (ctx.state !== "running") return false;
        } else if (ctx.state === "suspended") {
          void Promise.resolve(ctx.resume()).then(
            () => {
              if (useShared) notifyAudioRunning();
            },
            () => {},
          );
        }
        const now = ctx.currentTime;
        const maxBacklogSec = options?.maxBacklogSec;
        if (maxBacklogSec !== undefined && nextStart - now > maxBacklogSec) return false;
        const base = Math.max(now, Math.min(nextStart, now + (maxBacklogSec ?? MAX_QUEUE_SEC)));
        let lastEnd = base;
        for (const step of steps) {
          const start = base + step.delaySec;
          const end = start + step.durationSec;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = step.type;
          osc.frequency.setValueAtTime(step.frequency, start);
          gain.gain.setValueAtTime(MIN_GAIN, start);
          gain.gain.linearRampToValueAtTime(step.gain, start + Math.min(ATTACK_SEC, step.durationSec / 2));
          gain.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.onended = () => {
            scheduledStarts.delete(osc);
            osc.disconnect();
            gain.disconnect();
          };
          osc.start(start);
          osc.stop(end);
          scheduledStarts.set(osc, start);
          if (end > lastEnd) lastEnd = end;
        }
        nextStart = lastEnd + GAP_SEC;
        playedAt = nowMs();
        return true;
      } catch {
        return false;
      }
    },
    dropBacklog(): void {
      const ctx = peek();
      if (ctx === null) return;
      const now = ctx.currentTime;
      for (const [osc, start] of scheduledStarts) {
        if (start <= now) continue;
        osc.stop(now);
        scheduledStarts.delete(osc);
      }
      nextStart = 0;
    },
  };
}

export const sharedTonePlayer = createTonePlayer();

export function installSoundPrimer(
  shouldPrime: () => boolean,
  player: Pick<TonePlayer, "isRunning" | "prime"> = sharedTonePlayer,
  target: EventTarget | undefined = typeof window === "undefined" ? undefined : window,
): () => void {
  if (target === undefined) return () => {};
  const onGesture = () => {
    if (shouldPrime() && !player.isRunning()) player.prime();
  };
  const options: AddEventListenerOptions = { capture: true, passive: true };
  target.addEventListener("pointerdown", onGesture, options);
  target.addEventListener("keydown", onGesture, options);
  return () => {
    target.removeEventListener("pointerdown", onGesture, options);
    target.removeEventListener("keydown", onGesture, options);
  };
}
