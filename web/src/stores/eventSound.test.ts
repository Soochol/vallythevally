import { afterEach, describe, expect, it, vi } from "vitest";
import { audioBufferOf } from "../lib/sound/audioBuffer.testkit";
import { DEFAULT_SOUND_PREFS } from "../persist/soundPrefs";
import { playEventSound } from "./eventSound";
import { loadClip } from "./soundClips";
import { useUiStore } from "./ui";

vi.mock("../lib/sound/voices", () => ({ renderVoice: () => Promise.resolve(audioBufferOf([0.4, -0.4, 0.4, -0.4])) }));

const STEPS = [{ frequency: 880, delaySec: 0, durationSec: 0.1, gain: 0.1, type: "sine" as const }];
const player = () => ({ play: vi.fn(() => true), playClip: vi.fn(() => true) });
const setSounds = (change: Partial<typeof DEFAULT_SOUND_PREFS>) => useUiStore.getState().setSounds((sounds) => ({ ...sounds, ...change }));

describe("고른 소리 내기", () => {
  afterEach(() => setSounds(DEFAULT_SOUND_PREFS));

  it("바꾸지 않았으면 지금까지의 소리를 같은 크기로 낸다", () => {
    const to = player();
    playEventSound(to, "filled", STEPS);
    expect(to.play).toHaveBeenCalledWith(STEPS, { gain: 1 });
    expect(to.playClip).not.toHaveBeenCalled();
  });

  it("고른 소리가 아직 준비되지 않았으면 기본 소리를 내고, 준비되면 고른 소리를 낸다", async () => {
    setSounds({ events: { ...DEFAULT_SOUND_PREFS.events, filled: { choice: "bell", volume: 100 } } });
    const to = player();
    playEventSound(to, "filled", STEPS);
    expect(to.play).toHaveBeenCalledTimes(1);
    await loadClip("bell:up");
    playEventSound(to, "filled", STEPS);
    expect(to.playClip).toHaveBeenCalledTimes(1);
  });

  it("큰 체결의 긴 소리는 앞 0.5초만 낸다", async () => {
    setSounds({ events: { ...DEFAULT_SOUND_PREFS.events, "big-sell": { choice: "gong", volume: 100 } } });
    await loadClip("gong:down");
    const to = player();
    playEventSound(to, "big-sell", STEPS, { requireRunning: true });
    expect(to.playClip).toHaveBeenCalledWith(expect.anything(), { requireRunning: true, gain: 1, maxSec: 0.5 });
  });

  it("전체 크기가 0이면 아무 소리도 내지 않는다", () => {
    setSounds({ master: 0 });
    const to = player();
    expect(playEventSound(to, "filled", STEPS)).toBe(true);
    expect(to.play).not.toHaveBeenCalled();
  });
});
