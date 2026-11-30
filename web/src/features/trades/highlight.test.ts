import { describe, expect, test } from "vitest";
import type { TradeRow, TradeSide } from "./tape";
import {
  activeTiers,
  clampSoundFrom,
  DEFAULT_TRADE_HIGHLIGHT,
  formatTierWon,
  HIGHLIGHT_PRESETS,
  highlightTier,
  isTradeHighlightSoundEnabled,
  nextTierWon,
  NO_TIERS,
  parseTradeHighlight,
  presetOf,
  sameTradeHighlight,
} from "./highlight";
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

describe("체결 하이라이트 티어 판정", () => {
  test("경계값은 이상(>=)으로 판정한다", () => {
    const tiers = [30_000_000, 100_000_000, 300_000_000];
    expect(highlightTier(trade(29_999_999, 1), tiers)).toBe(0);
    expect(highlightTier(trade(30_000_000, 1), tiers)).toBe(1);
    expect(highlightTier(trade(99_999_999, 1), tiers)).toBe(1);
    expect(highlightTier(trade(100_000_000, 1), tiers)).toBe(2);
    expect(highlightTier(trade(299_999_999, 1), tiers)).toBe(2);
    expect(highlightTier(trade(300_000_000, 1), tiers)).toBe(3);
    expect(highlightTier(trade(500_000, 1_000), tiers)).toBe(3);
  });

  test("1~3단과 빈 배열을 올바르게 처리한다", () => {
    expect(highlightTier(trade(1_000_000, 1_000), NO_TIERS)).toBe(0);
    expect(highlightTier(trade(50_000, 599), [30_000_000])).toBe(0);
    expect(highlightTier(trade(50_000, 600), [30_000_000])).toBe(1);
    expect(highlightTier(trade(50_000, 10_000), [30_000_000])).toBe(1);
    expect(highlightTier(trade(50_000, 2_000), [30_000_000, 100_000_000])).toBe(2);
    expect(highlightTier(trade(50_000, 10_000), [30_000_000, 100_000_000])).toBe(2);
  });

  test("방향(side)과 무관하게 체결 금액만으로 판정한다", () => {
    const tiers = DEFAULT_TRADE_HIGHLIGHT.tiersWon;
    expect(highlightTier(trade(100_000, 1_000, "buy"), tiers)).toBe(2);
    expect(highlightTier(trade(100_000, 1_000, "sell"), tiers)).toBe(2);
    expect(highlightTier(trade(100_000, 1_000, "none"), tiers)).toBe(2);
  });
});

describe("체결 하이라이트 설정 파서·프리셋·활성 티어", () => {
  test("프리셋과 기본값이 설계와 일치하고 presetOf가 일치 여부를 계산한다", () => {
    expect(HIGHLIGHT_PRESETS.map((p) => [p.key, p.label, p.tiersWon])).toEqual([
      ["small", "소형주", [10_000_000, 30_000_000, 100_000_000]],
      ["base", "기본", [30_000_000, 100_000_000, 300_000_000]],
      ["large", "대형주", [100_000_000, 500_000_000, 1_000_000_000]],
    ]);
    expect(DEFAULT_TRADE_HIGHLIGHT).toEqual({
      enabled: true,
      tiersWon: [30_000_000, 100_000_000, 300_000_000],
      soundFrom: 0,
    });
    expect(presetOf([10_000_000, 30_000_000, 100_000_000])).toBe("small");
    expect(presetOf([30_000_000, 100_000_000, 300_000_000])).toBe("base");
    expect(presetOf([100_000_000, 500_000_000, 1_000_000_000])).toBe("large");
    expect(presetOf([30_000_000, 100_000_000])).toBe("custom");
    expect(presetOf([50_000_000, 100_000_000, 300_000_000])).toBe("custom");
  });

  test("유효한 1~3단 설정과 soundFrom을 읽고 단계 수보다 큰 soundFrom은 마지막 단으로 줄인다", () => {
    expect(parseTradeHighlight({ enabled: false, tiersWon: [10_000_000] })).toEqual({
      enabled: false,
      tiersWon: [10_000_000],
      soundFrom: 0,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [20_000_000, 80_000_000], soundFrom: 2 })).toEqual({
      enabled: true,
      tiersWon: [20_000_000, 80_000_000],
      soundFrom: 2,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [20_000_000, 80_000_000], soundFrom: 3 })).toEqual({
      enabled: true,
      tiersWon: [20_000_000, 80_000_000],
      soundFrom: 2,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [20_000_000], soundFrom: 3 })).toEqual({
      enabled: true,
      tiersWon: [20_000_000],
      soundFrom: 1,
    });
    expect(parseTradeHighlight({ enabled: true, tiersWon: [10_000_000, 50_000_000, 200_000_000], soundFrom: 3, extra: 1 })).toEqual({
      enabled: true,
      tiersWon: [10_000_000, 50_000_000, 200_000_000],
      soundFrom: 3,
    });
    for (const badSound of [-1, 4, 1.5, "2", null, true]) {
      expect(parseTradeHighlight({ enabled: true, tiersWon: [30_000_000, 100_000_000], soundFrom: badSound }).soundFrom).toBe(0);
    }
    expect(clampSoundFrom(3, 2)).toBe(2);
    expect(clampSoundFrom(0, 1)).toBe(0);
    expect(isTradeHighlightSoundEnabled({ enabled: true, tiersWon: [30_000_000], soundFrom: 1 })).toBe(true);
    expect(isTradeHighlightSoundEnabled({ enabled: false, tiersWon: [30_000_000], soundFrom: 1 })).toBe(false);
    expect(isTradeHighlightSoundEnabled({ enabled: true, tiersWon: [30_000_000], soundFrom: 0 })).toBe(false);
  });

  test("순서 어긋남·중복·1천만 미만·빈 배열·4개 이상·타입 오류는 기본값으로 되돌린다", () => {
    for (const bad of [undefined, null, [], "on", 42]) {
      expect(parseTradeHighlight(bad)).toEqual(DEFAULT_TRADE_HIGHLIGHT);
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
    expect(parseTradeHighlight({ enabled: "yes", tiersWon: [50_000_000] })).toEqual({
      enabled: true,
      tiersWon: [50_000_000],
      soundFrom: 0,
    });
    expect(parseTradeHighlight({ enabled: false, tiersWon: [100_000_000, 30_000_000] })).toEqual({
      enabled: false,
      tiersWon: DEFAULT_TRADE_HIGHLIGHT.tiersWon,
      soundFrom: 0,
    });
  });

  test("activeTiers는 꺼져 있으면 고정된 빈 배열 참조를, 켜져 있으면 tiersWon 참조를 돌려준다", () => {
    const custom = { enabled: true, tiersWon: [20_000_000, 60_000_000], soundFrom: 0 as const };
    expect(activeTiers(custom)).toBe(custom.tiersWon);
    expect(activeTiers({ enabled: false, tiersWon: custom.tiersWon, soundFrom: 2 })).toBe(NO_TIERS);
  });

  test("sameTradeHighlight는 값 일치 여부를 비교한다", () => {
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, tiersWon: [30_000_000, 100_000_000, 300_000_000], soundFrom: 0 })).toBe(true);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: false, tiersWon: [30_000_000, 100_000_000, 300_000_000], soundFrom: 0 })).toBe(false);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, tiersWon: [30_000_000, 100_000_000, 300_000_000], soundFrom: 2 })).toBe(false);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, tiersWon: [30_000_000, 100_000_000], soundFrom: 0 })).toBe(false);
    expect(sameTradeHighlight(DEFAULT_TRADE_HIGHLIGHT, { enabled: true, tiersWon: [30_000_000, 100_000_000, 400_000_000], soundFrom: 0 })).toBe(false);
  });

  test("formatTierWon은 입력 파서와 왕복하고 nextTierWon은 오름차순 다음 단을 만든다", () => {
    for (const [won, text] of [
      [10_000_000, "1천만"],
      [30_000_000, "3천만"],
      [35_000_000, "3,500만"],
      [100_000_000, "1억"],
      [150_000_000, "1.5억"],
      [1_000_000_000, "10억"],
    ] as const) {
      expect(formatTierWon(won)).toBe(text);
      expect(parseWonInput(text, { clampMin: false })).toBe(won);
    }
    expect(nextTierWon([30_000_000])).toBe(100_000_000);
    expect(nextTierWon([30_000_000, 100_000_000])).toBe(300_000_000);
    expect(nextTierWon([500_000_000])).toBe(1_000_000_000);
  });
});
