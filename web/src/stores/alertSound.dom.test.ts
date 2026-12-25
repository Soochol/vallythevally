// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { playEventSound, stop } = vi.hoisted(() => ({ playEventSound: vi.fn(), stop: vi.fn() }));
vi.mock("./eventSound", async (original) => ({ ...(await original<typeof import("./eventSound")>()), playEventSound }));
vi.mock("../lib/sound/tonePlayer", async (original) => ({ ...(await original<typeof import("../lib/sound/tonePlayer")>()), createTonePlayer: () => ({ play: vi.fn(), stop }) }));

import { silenceAlerts, soundAlert } from "./alertSound";
import { useUiStore } from "./ui";

const call = { side: "up", name: "삼성전자", price: 70_500 } as const;

describe("볼 때까지 울리는 알림", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    playEventSound.mockClear();
    stop.mockClear();
    useUiStore.setState((s) => ({ prefs: { ...s.prefs, sounds: { ...s.prefs.sounds, priceAlert: true, alertRepeat: "until-seen" } } }));
  });
  afterEach(() => {
    silenceAlerts();
    vi.useRealTimers();
  });

  it("보지 않으면 세 번까지 울린다", () => {
    soundAlert(call, () => true);
    vi.advanceTimersByTime(60_000);
    expect(playEventSound).toHaveBeenCalledTimes(3);
  });

  it("멈추면 나던 소리도 끊고 되풀이하지 않는다", () => {
    soundAlert(call, () => true);
    silenceAlerts();
    vi.advanceTimersByTime(60_000);
    expect(playEventSound).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
  });
});
