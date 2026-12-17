import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTonePlayer,
  installSoundPrimer,
  isSharedAudioRunning,
  subscribeAudioRunning,
  type ToneStep,
} from "./tonePlayer";

interface FakeAudioEnv {
  readonly context: AudioContext;
  readonly oscillators: { readonly frequency: number; readonly startAt: number; stopAt: number }[];
  resumeCalls: number;
  state: AudioContextState;
  currentTime: number;
}

function createFakeAudioEnv(initialState: AudioContextState = "running", initialTime = 1): FakeAudioEnv {
  const oscillators: FakeAudioEnv["oscillators"] = [];
  const env: FakeAudioEnv = {
    context: null as unknown as AudioContext,
    oscillators,
    resumeCalls: 0,
    state: initialState,
    currentTime: initialTime,
  };
  const ctx = {
    get state() {
      return env.state;
    },
    get currentTime() {
      return env.currentTime;
    },
    destination: {},
    resume() {
      env.resumeCalls += 1;
      env.state = "running";
      return Promise.resolve();
    },
    createOscillator() {
      let frequency = 0;
      let startAt = 0;
      let scheduled: FakeAudioEnv["oscillators"][number] | null = null;
      return {
        type: "sine" as OscillatorType,
        frequency: { setValueAtTime(value: number) { frequency = value; } },
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start(when = 0) { startAt = when; },
        stop(when = 0) {
          if (scheduled !== null) {
            scheduled.stopAt = when;
            return;
          }
          scheduled = { frequency, startAt, stopAt: when };
          oscillators.push(scheduled);
        },
      };
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
      };
    },
  };
  (env as { context: AudioContext }).context = ctx as unknown as AudioContext;
  return env;
}

const BLIP: readonly ToneStep[] = [{ frequency: 1319, delaySec: 0, durationSec: 0.045, gain: 0.08, type: "sine" }];

describe("공용 tonePlayer", () => {
  const created: FakeAudioEnv[] = [];

  afterEach(() => {
    for (const env of created) env.state = "closed";
    created.length = 0;
    vi.unstubAllGlobals();
  });

  it("기본 공유 컨텍스트를 쓰는 여러 재생기가 AudioContext를 앱 전체에서 한 번만 만든다", () => {
    let ctorCalls = 0;
    const env = createFakeAudioEnv("suspended", 1);
    created.push(env);
    vi.stubGlobal("AudioContext", function AudioContextStub() {
      ctorCalls += 1;
      return env.context;
    });

    let clock = 1_000;
    const orderPlayer = createTonePlayer(undefined, () => clock);
    const tradePlayer = createTonePlayer(undefined, () => clock);

    expect(orderPlayer.isRunning()).toBe(false);
    expect(tradePlayer.isRunning()).toBe(false);
    expect(ctorCalls).toBe(0);

    orderPlayer.prime();
    expect(ctorCalls).toBe(1);
    expect(orderPlayer.isRunning()).toBe(true);
    expect(tradePlayer.isRunning()).toBe(true);

    expect(orderPlayer.play(BLIP)).toBe(true);
    clock = 1_500;
    expect(tradePlayer.play(BLIP, { requireRunning: true })).toBe(true);
    expect(ctorCalls).toBe(1);
    expect(orderPlayer.lastPlayedAt()).toBe(1_000);
    expect(tradePlayer.lastPlayedAt()).toBe(1_500);
  });

  it("requireRunning이면 suspended 상태에서 resume·재생하지 않고 lastPlayedAt도 갱신하지 않는다", () => {
    const env = createFakeAudioEnv("suspended", 2);
    let clock = 500;
    const player = createTonePlayer(() => env.context, () => clock);

    expect(player.lastPlayedAt()).toBe(Number.NEGATIVE_INFINITY);
    expect(player.play(BLIP, { requireRunning: true })).toBe(false);
    expect(env.resumeCalls).toBe(0);
    expect(env.oscillators).toHaveLength(0);
    expect(player.lastPlayedAt()).toBe(Number.NEGATIVE_INFINITY);

    env.state = "running";
    clock = 800;
    expect(player.play(BLIP, { requireRunning: true })).toBe(true);
    expect(env.oscillators).toHaveLength(1);
    expect(player.lastPlayedAt()).toBe(800);
  });

  it("maxBacklogSec 안에서는 겹치지 않게 이어 예약하고, 넘치면 버렸다가 시간이 지나면 다시 받는다", () => {
    const env = createFakeAudioEnv("running", 1);
    const player = createTonePlayer(() => env.context);
    const playBlip = () => player.play(BLIP, { requireRunning: true, maxBacklogSec: 1 });

    const accepted = Array.from({ length: 30 }, playBlip).filter(Boolean).length;
    expect(accepted).toBe(15);
    expect(env.oscillators).toHaveLength(accepted);
    for (const [index, osc] of env.oscillators.entries()) {
      if (index > 0) expect(osc.startAt).toBeGreaterThan(env.oscillators[index - 1]!.stopAt);
    }

    env.currentTime = 1.5;
    expect(playBlip()).toBe(true);
  });

  it("dropBacklog은 아직 시작하지 않은 소리만 취소하고 다음 소리를 바로 낸다", () => {
    const env = createFakeAudioEnv("running", 1);
    const player = createTonePlayer(() => env.context);
    for (let i = 0; i < 4; i += 1) player.play(BLIP, { maxBacklogSec: 1 });

    env.currentTime = 1.08;
    player.dropBacklog();
    expect(env.oscillators.map((osc) => osc.stopAt > osc.startAt)).toEqual([true, true, false, false]);

    env.currentTime = 1.2;
    player.play(BLIP, { maxBacklogSec: 1 });
    expect(env.oscillators.at(-1)!.startAt).toBe(1.2);
  });

  it("installSoundPrimer는 조건이 켜져 있을 때만 제스처에서 prime을 호출한다", () => {
    const env = createFakeAudioEnv("suspended", 1);
    created.push(env);
    vi.stubGlobal("AudioContext", function AudioContextStub() {
      return env.context;
    });
    const target = new EventTarget();
    let enabled = false;

    const stop = installSoundPrimer(() => enabled, undefined, target);
    target.dispatchEvent(new Event("pointerdown"));
    expect(env.resumeCalls).toBe(0);

    enabled = true;
    target.dispatchEvent(new Event("keydown"));
    expect(env.resumeCalls).toBe(1);
    target.dispatchEvent(new Event("pointerdown"));
    expect(env.resumeCalls).toBe(1);

    env.state = "suspended";
    stop();
    target.dispatchEvent(new Event("pointerdown"));
    expect(env.resumeCalls).toBe(1);
  });

  it("subscribeAudioRunning은 공유 AudioContext가 running이 되면 구독자에게 알린다", async () => {
    const env = createFakeAudioEnv("suspended", 1);
    created.push(env);
    vi.stubGlobal("AudioContext", function AudioContextStub() {
      return env.context;
    });

    const states: boolean[] = [];
    const unsubscribe = subscribeAudioRunning(() => {
      states.push(isSharedAudioRunning());
    });

    expect(isSharedAudioRunning()).toBe(false);
    const player = createTonePlayer();
    player.prime();
    await Promise.resolve();

    expect(isSharedAudioRunning()).toBe(true);
    expect(states.at(-1)).toBe(true);
    unsubscribe();
  });
});
