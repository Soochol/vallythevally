import { describe, expect, test } from "vitest";
import type { TradeRow, TradeSide } from "../../feed/tradeTape";
import {
  activeThresholdWon,
  DEFAULT_TRADE_HIGHLIGHT,
  formatThresholdWon,
  HIGHLIGHT_PRESETS,
  isTradeHighlighted,
  isTradeHighlightSoundEnabled,
  parseTradeHighlight,
  presetOf,
  sameTradeHighlight,
} from "./tradeHighlight";
import { parseWonInput } from "../../lib/won";

const trade = (price: number, quantity: number, side: TradeSide = "buy"): TradeRow => ({
  kind: "trade",
  key: "t1",
  origin: "live",
  secondOfDay: 32_400,
  price,
  quantity,
  side,
  venue: "krx",
  receivedAt: 1,
});

describe("체결 하이라이트 단일 기준 판정", () => {
  test("경계값은 이상(>=)으로 판정하고 기준이 null이면 강조하지 않는다", () => {
    expect(isTradeHighlighted(trade(29_999_999, 1), 30_000_000)).toBe(false);
    expect(isTradeHighlighted(trade(30_000_000, 1), 30_000_000)).toBe(true);
    expect(isTradeHighlighted(trade(500_000, 1_000), 30_000_000)).toBe(true);
    expect(isTradeHighlighted(trade(1_000_000, 1_000), null)).toBe(false);
  });

  test("방향(side)과 무관하게 체결 금액만으로 판정한다", () => {
    const threshold = DEFAULT_TRADE_HIGHLIGHT.thresholdWon;
    expect(isTradeHighlighted(trade(100_000, 300, "buy"), threshold)).toBe(true);
    expect(isTradeHighlighted(trade(100_000, 300, "sell"), threshold)).toBe(true);
    expect(isTradeHighlighted(trade(100_000, 300, "none"), threshold)).toBe(true);
  });
});

describe("체결 하이라이트 설정 파서·프리셋·활성 기준", () => {
  test("프리셋과 기본값이 단일 기준과 일치하고 presetOf가 일치 여부를 계산한다", () => {
    expect(HIGHLIGHT_PRESETS.map((p) => [p.key, p.label, p.thresholdWon])).toEqual([
      ["small", "소형주", 10_000_000],
      ["base", "기본", 30_000_000],
      ["large", "대형주", 100_000_000],
    ]);
    expect(DEFAULT_TRADE_HIGHLIGHT).toEqual({
      enabled: true,
      thresholdWon: 30_000_000,
      sound: false,
    });
    expect(presetOf(10_000_000)).toBe("small");
    expect(presetOf(30_000_000)).toBe("base");
    expect(presetOf(100_000_000)).toBe("large");
    expect(presetOf(50_000_000)).toBe("custom");
  });

  test("새 형식의 thresholdWon과 sound를 파싱하고 이전 tiersWon·soundFrom 저장값을 하위 호환 마이그레이션한다", () => {
    expect(parseTradeHighlight({ enabled: false, thresholdWon: 10_000_000, sound: true })).toEqual({
      enabled: false,
      thresholdWon: 10_000_000,
      sound: true,
    });
    expect(parseTradeHighlight({ enabled: true, thresholdWon: 50_000_000, sound: false, extra: 1 })).toEqual({
      enabled: true,
      thresholdWon: 50_000_000,
      sound: false,
    });

    expect(parseTradeHighlight({ enabled: true, tiersWon: [10_000_000, 30_000_000, 100_000_000], soundFrom: 0 })).toEqual({
      enabled: true,
      thresholdWon: 10_000_000,
      sound: false,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [20_000_000, 80_000_000], soundFrom: 2 })).toEqual({
      enabled: true,
      thresholdWon: 20_000_000,
      sound: true,
    });
    expect(parseTradeHighlight({ enabled: false, tiersWon: [100_000_000, 500_000_000, 1_000_000_000], soundFrom: 3 })).toEqual({
      enabled: false,
      thresholdWon: 100_000_000,
      sound: true,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [50_000_000], soundFrom: 1 })).toEqual({
      enabled: true,
      thresholdWon: 50_000_000,
      sound: true,
    });

    for (const badSound of [-1, 4, 1.5, "2", null, true]) {
      expect(parseTradeHighlight({ enabled: true, tiersWon: [30_000_000, 100_000_000], soundFrom: badSound }).sound).toBe(false);
    }
    for (const badSound of [1, 0, "on", null]) {
      expect(parseTradeHighlight({ enabled: true, thresholdWon: 30_000_000, sound: badSound }).sound).toBe(false);
    }

    expect(isTradeHighlightSoundEnabled({ enabled: true, thresholdWon: 30_000_000, sound: true })).toBe(true);
    expect(isTradeHighlightSoundEnabled({ enabled: false, thresholdWon: 30_000_000, sound: true })).toBe(false);
    expect(isTradeHighlightSoundEnabled({ enabled: true, thresholdWon: 30_000_000, sound: false })).toBe(false);
  });

  test("1천만 미만·잘못된 타입·손상된 레거시 배열은 기본값으로 되돌린다", () => {
    for (const bad of [undefined, null, [], "on", 42]) {
      expect(parseTradeHighlight(bad)).toEqual(DEFAULT_TRADE_HIGHLIGHT);
    }
    for (const badThreshold of [0, 9_999_999, -10_000_000, Number.NaN, Number.POSITIVE_INFINITY, 30_000_000.5, "30m", null]) {
      expect(parseTradeHighlight({ enabled: true, thresholdWon: badThreshold })).toEqual(DEFAULT_TRADE_HIGHLIGHT);
    }
    for (const badTiers of [
      [],
      [9_999_999],
      [0, 30_000_000],
      [30_000_000, 30_000_000],
      [100_000_000, 30_000_000],
      [10_000_000, 30_000_000, 100_000_000, 300_000_000],
      ["30000000"],
      [Number.NaN],
      [Number.POSITIVE_INFINITY],
      [30_000_000.5],
      "30m",
      null,
    ]) {
      expect(parseTradeHighlight({ enabled: true, tiersWon: badTiers })).toEqual(DEFAULT_TRADE_HIGHLIGHT);
    }
    expect(parseTradeHighlight({ enabled: "yes", thresholdWon: 50_000_000 })).toEqual({
      enabled: true,
      thresholdWon: 50_000_000,
      sound: false,
    });
    expect(parseTradeHighlight({ enabled: false, tiersWon: [100_000_000, 30_000_000] })).toEqual({
      enabled: false,
      thresholdWon: DEFAULT_TRADE_HIGHLIGHT.thresholdWon,
      sound: false,
    });
  });

  test("activeThresholdWon은 꺼져 있으면 null을, 켜져 있으면 기준 금액을 돌려준다", () => {
    const custom = { enabled: true, thresholdWon: 20_000_000, sound: false };
    expect(activeThresholdWon(custom)).toBe(20_000_000);
    expect(activeThresholdWon({ enabled: false, thresholdWon: 20_000_000, sound: true })).toBeNull();
  });

  test("sameTradeHighlight는 값 일치 여부를 비교한다", () => {
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, thresholdWon: 30_000_000, sound: false })).toBe(true);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: false, thresholdWon: 30_000_000, sound: false })).toBe(false);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, thresholdWon: 30_000_000, sound: true })).toBe(false);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, thresholdWon: 50_000_000, sound: false })).toBe(false);
  });

  test("formatThresholdWon은 입력 파서와 왕복한다", () => {
    for (const [won, text] of [
      [10_000_000, "1천만"],
      [30_000_000, "3천만"],
      [35_000_000, "3,500만"],
      [100_000_000, "1억"],
      [150_000_000, "1.5억"],
      [1_000_000_000, "10억"],
    ] as const) {
      expect(formatThresholdWon(won)).toBe(text);
      expect(parseWonInput(text, { clampMin: false })).toBe(won);
    }
  });
});
