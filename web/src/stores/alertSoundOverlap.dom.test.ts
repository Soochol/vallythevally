// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const LONG_SEC = 5;

vi.mock("./eventSound", async (original) => ({
  ...(await original<typeof import("./eventSound")>()),
  playEventSound: (player: { play(steps: readonly object[]): boolean }) => player.play([{ frequency: 440, delaySec: 0, durationSec: LONG_SEC, gain: 0.1, type: "sine" }]),
}));

import { silenceAlerts, soundAlert } from "./alertSound";
import { useUiStore } from "./ui";

const price = { side: "up", name: "삼성전자", price: 70_500 } as const;
const indicator = { name: "삼성전자", label: "골든" } as const;

interface Sound {
  start: number;
  stop: number;
}

const heard: Sound[] = [];
const spoken: string[] = [];
let originMs = 0;
const nowSec = () => (Date.now() - originMs) / 1000;
const param = { setValueAtTime: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} };

class FakeContext {
  readonly state = "running";
  readonly destination = {};
  get currentTime() {
    return nowSec();
  }
  createGain() {
    return { gain: param, connect: () => {}, disconnect: () => {} };
  }
  createOscillator() {
    const sound: Sound = { start: 0, stop: Number.POSITIVE_INFINITY };
    return {
      type: "sine",
      frequency: param,
      connect: () => {},
      disconnect: () => {},
      onended: null,
      start: (at: number) => {
        sound.start = at;
        heard.push(sound);
      },
      stop: (at: number) => {
        sound.stop = Math.min(sound.stop, at);
      },
    };
  }
}

const audible = () => heard.filter(({ start, stop }) => stop > start).map(({ start, stop }) => [start, stop]);
const after = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const repeatUntilSeen = (alertRepeat: "once" | "until-seen") => useUiStore.setState((s) => ({ prefs: { ...s.prefs, sounds: { ...s.prefs.sounds, priceAlert: true, alertRepeat } } }));
const unseen = () => true;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.stubGlobal("AudioContext", FakeContext);
  originMs = Date.now() - 100_000;
  heard.length = 0;
  spoken.length = 0;
  repeatUntilSeen("once");
});

afterEach(() => {
  silenceAlerts();
  vi.useRealTimers();
});

const START = 100;

test("긴 소리의 지표 알림은 앞 알림 소리가 나는 동안 새로 내지 않고, 끝난 뒤에는 다시 낸다", async () => {
  soundAlert(indicator, unseen);
  await after(2.75);
  soundAlert(indicator, unseen);
  expect(audible()).toEqual([[START, START + 5]]);
  await after(3);
  soundAlert(indicator, unseen);
  expect(audible()).toEqual([[START, START + 5], [START + 5.75, START + 10.75]]);
});

test("지표 알림은 가격 알림 소리가 나는 동안 나지 않는다", async () => {
  soundAlert(price, unseen);
  await after(1);
  soundAlert(indicator, unseen);
  expect(audible()).toEqual([[START, START + 5]]);
});

test("가격 알림이 지표 알림 소리 도중 울리면 지표 소리를 멈추고 가격 소리를 낸다", async () => {
  soundAlert(indicator, unseen);
  await after(1);
  soundAlert(price, unseen);
  expect(audible()).toEqual([[START, START + 1], [START + 1, START + 6]]);
});

test("가격 알림끼리는 전과 같이 이어서 낸다", async () => {
  soundAlert(price, unseen);
  await after(1);
  soundAlert(price, unseen);
  expect(audible()).toEqual([[START, START + 5], [START + 1.25, START + 6.25]]);
});

describe("볼 때까지 되풀이", () => {
  beforeEach(() => repeatUntilSeen("until-seen"));

  test("지표 알림이 울려도 가격 알림의 되풀이는 세 번을 채운다", async () => {
    let priceChecks = 0;
    soundAlert(price, () => {
      priceChecks += 1;
      return true;
    });
    await after(1);
    soundAlert(indicator, () => false);
    await after(60);
    expect(priceChecks).toBe(2);
    expect(audible()).toHaveLength(3);
  });

  test("소리가 나는 중에 온 지표 알림은 조용해진 뒤의 되풀이에서 낸다", async () => {
    soundAlert(price, () => false);
    await after(1.5);
    soundAlert(indicator, unseen);
    await after(60);
    expect(audible()).toEqual([[START, START + 5], [START + 5.5, START + 10.5], [START + 13.5, START + 18.5], [START + 21.5, START + 26.5]]);
  });
});

test("읽어 주는 소리도 가격 알림을 읽는 동안에는 지표 알림을 읽지 않는다", async () => {
  vi.stubGlobal("SpeechSynthesisUtterance", class {
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    constructor(readonly text: string) {}
  });
  Object.defineProperty(window, "speechSynthesis", {
    configurable: true,
    value: {
      getVoices: () => [{ lang: "ko-KR", localService: true }],
      speak: (utterance: { text: string; onstart: (() => void) | null; onend: (() => void) | null }) => {
        spoken.push(utterance.text);
        utterance.onstart?.();
        setTimeout(() => utterance.onend?.(), LONG_SEC * 1000);
      },
      cancel: () => {},
    },
  });
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, sounds: { ...s.prefs.sounds, events: { ...s.prefs.sounds.events, "alert-up": { ...s.prefs.sounds.events["alert-up"], choice: "speech" } } } } }));
  soundAlert(price, unseen);
  await after(1);
  soundAlert(indicator, unseen);
  await after(20);
  expect(spoken).toEqual(["삼성전자 70,500원에 도달했습니다"]);
  Reflect.deleteProperty(window, "speechSynthesis");
});
