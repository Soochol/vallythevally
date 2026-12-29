import { VOICE_IDS } from "../lib/sound/voiceIds";
import { describe, expect, it } from "vitest";
import { DEFAULT_SOUND_PREFS, masterGain, parseSoundPrefs } from "./soundPrefs";
import { DEFAULT_UI_PREFS, parseUiState, toUiState } from "./uiState";

describe("소리 설정", () => {
  it("저장한 값이 없으면 모두 기본 소리이고 크기는 지금까지와 같다", () => {
    expect(parseSoundPrefs(undefined)).toEqual(DEFAULT_SOUND_PREFS);
    expect(masterGain(DEFAULT_SOUND_PREFS.master)).toBe(1);
    expect(VOICE_IDS).toHaveLength(20);
  });

  it("고른 소리는 저장했다 읽어도 같다", () => {
    const sounds = { ...DEFAULT_SOUND_PREFS, master: 40, alertRepeat: "until-seen" as const, events: { ...DEFAULT_SOUND_PREFS.events, filled: { choice: "speech" as const, volume: 140 }, "big-buy": { choice: "my:a1" as const, volume: 60 } } };
    const saved = JSON.parse(JSON.stringify(toUiState({ ...DEFAULT_UI_PREFS, sounds }, {})));
    expect(parseUiState(saved).prefs.sounds).toEqual(sounds);
  });

  it("채팅 소리는 처음에 부를 때만 나고, 고른 때를 읽으며, 말은 쓰지 않는다", () => {
    expect(parseSoundPrefs({}).chat).toBe("calls");
    expect(parseSoundPrefs({ chat: "all" }).chat).toBe("all");
    expect(parseSoundPrefs({ chat: "loud", events: { chat: { choice: "speech", volume: 80 } } })).toMatchObject({ chat: "calls", events: { chat: { choice: "base", volume: 80 } } });
  });

  it("틀린 값은 그 항목만 기본으로 읽고, 큰 체결에는 말을 쓰지 않는다", () => {
    const parsed = parseSoundPrefs({ master: 400, events: { filled: { choice: "bell", volume: 50 }, "big-sell": { choice: "speech", volume: 100 }, "alert-up": { choice: "nope", volume: -5 } } });
    expect(parsed.master).toBe(DEFAULT_SOUND_PREFS.master);
    expect(parsed.events.filled).toEqual({ choice: "bell", volume: 50 });
    expect(parsed.events["big-sell"].choice).toBe("base");
    expect(parsed.events["alert-up"]).toEqual({ choice: "base", volume: 100 });
  });
});
