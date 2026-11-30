import { describe, expect, test } from "vitest";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DEFAULT_TRADE_HIGHLIGHT } from "./highlight";
import {
  EMPTY_SOUND_GATE,
  gateTradeSound,
  GLOBAL_MIN_GAP_MS,
  MAX_TRADE_AGE_MS,
  ORDER_SOUND_PRIORITY_MS,
  SYMBOL_COOLDOWN_MS,
  TRADE_SOUND_TONES,
  tradeSoundPreviewSteps,
} from "./tradeSound";

const SAMSUNG = "005930" as SymbolCode;
const HYNIX = "000660" as SymbolCode;
const BASE_TIERS = DEFAULT_TRADE_HIGHLIGHT.tiersWon;

const feedTrade = (price: number, qty: number, nowMs: number, ageMs = 0): FeedTrade => ({
  t: (nowMs - ageMs) / 1_000,
  price,
  qty,
  venue: "krx",
  strength: 100,
});

describe("체결 소리 톤과 미리 듣기 시퀀스", () => {
  test("매수·매도 주파수와 티어별 블립 수·간격·게인이 정책과 일치한다", () => {
    expect(TRADE_SOUND_TONES.buy[1]).toEqual([
      { frequency: 1_319, delaySec: 0, durationSec: 0.045, gain: 0.06, type: "sine" },
    ]);
    expect(TRADE_SOUND_TONES.buy[2]).toEqual([
      { frequency: 1_319, delaySec: 0, durationSec: 0.045, gain: 0.08, type: "sine" },
      { frequency: 1_319, delaySec: 0.07, durationSec: 0.045, gain: 0.08, type: "sine" },
    ]);
    expect(TRADE_SOUND_TONES.buy[3].map((s) => [s.frequency, Number(s.delaySec.toFixed(2)), s.gain, s.type])).toEqual([
      [1_319, 0, 0.1, "sine"],
      [1_319, 0.07, 0.1, "sine"],
      [1_319, 0.14, 0.1, "sine"],
    ]);
    expect(TRADE_SOUND_TONES.sell[2].map((s) => [s.frequency, Number(s.delaySec.toFixed(2)), s.gain])).toEqual([
      [587, 0, 0.08],
      [587, 0.07, 0.08],
    ]);
  });

  test("tradeSoundPreviewSteps는 선택한 단계 이상만 매수·매도 순으로 구성한다", () => {
    const fromTwo = tradeSoundPreviewSteps(3, 2);
    expect(fromTwo).toHaveLength((2 + 3) * 2);
    expect(fromTwo.slice(0, 5).every((step) => step.frequency === 1_319)).toBe(true);
    expect(fromTwo.slice(5).every((step) => step.frequency === 587)).toBe(true);
    for (let index = 1; index < fromTwo.length; index += 1) {
      expect(fromTwo[index]!.delaySec).toBeGreaterThan(fromTwo[index - 1]!.delaySec);
    }

    const fromOff = tradeSoundPreviewSteps(2, 0);
    expect(fromOff).toHaveLength((1 + 2) * 2);
  });
});

describe("gateTradeSound 순수 게이트 규칙", () => {
  test("soundFrom이 0이거나 티어가 비면 언제나 null이다", () => {
    const now = 1_700_000_000_000;
    const big = [feedTrade(100_000, 5_000, now)];
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, big, now, BASE_TIERS, 0)).toEqual({
      gate: EMPTY_SOUND_GATE,
      cue: null,
    });
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, big, now, [], 1)).toEqual({
      gate: EMPTY_SOUND_GATE,
      cue: null,
    });
  });

  test("한 묶음에서는 금액이 가장 큰 체결 하나만 본다", () => {
    const now = 1_700_000_000_000;
    const batch = [
      feedTrade(100_000, 400, now),
      feedTrade(100_000, -3_500, now),
      feedTrade(100_000, 1_500, now),
    ];
    const result = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, batch, now, BASE_TIERS, 1);
    expect(result.cue).toEqual({
      symbol: SAMSUNG,
      side: "sell",
      tier: 3,
      amountWon: 350_000_000,
    });
  });

  test("방향이 없는 체결(qty=0)과 5초 넘게 지난 체결은 울리지 않는다", () => {
    const now = 1_700_000_000_000;
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 0, now)], now, BASE_TIERS, 1).cue).toBeNull();
    expect(
      gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS + 1)], now, BASE_TIERS, 1).cue,
    ).toBeNull();
    expect(
      gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS)], now, BASE_TIERS, 1).cue?.tier,
    ).toBe(3);

    const mixed = [
      feedTrade(100_000, 5_000, now, MAX_TRADE_AGE_MS + 500),
      feedTrade(100_000, 1_200, now, 100),
    ];
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, mixed, now, BASE_TIERS, 2).cue).toEqual({
      symbol: SAMSUNG,
      side: "buy",
      tier: 2,
      amountWon: 120_000_000,
    });
  });

  test("전역 최소 간격 250ms 안 두 번째 체결은 큐에 넣지 않고 버린다", () => {
    const now = 1_700_000_000_000;
    const first = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 1_000, now)], now, BASE_TIERS, 2);
    expect(first.cue?.tier).toBe(2);

    const tooSoon = gateTradeSound(
      first.gate,
      HYNIX,
      [feedTrade(100_000, 4_000, now + GLOBAL_MIN_GAP_MS - 1)],
      now + GLOBAL_MIN_GAP_MS - 1,
      BASE_TIERS,
      2,
    );
    expect(tooSoon.cue).toBeNull();
    expect(tooSoon.gate).toBe(first.gate);

    const afterGap = gateTradeSound(
      tooSoon.gate,
      HYNIX,
      [feedTrade(100_000, 4_000, now + GLOBAL_MIN_GAP_MS)],
      now + GLOBAL_MIN_GAP_MS,
      BASE_TIERS,
      2,
    );
    expect(afterGap.cue).toEqual({
      symbol: HYNIX,
      side: "buy",
      tier: 3,
      amountWon: 400_000_000,
    });
  });

  test("같은 종목 1.5초 쿨다운 중 같은·낮은 티어는 버리고 더 높은 티어는 통과시킨다", () => {
    const now = 1_700_000_000_000;
    const first = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 1_000, now)], now, BASE_TIERS, 1);
    expect(first.cue?.tier).toBe(2);

    const lower = gateTradeSound(
      first.gate,
      SAMSUNG,
      [feedTrade(100_000, 400, now + 400)],
      now + 400,
      BASE_TIERS,
      1,
    );
    expect(lower.cue).toBeNull();

    const same = gateTradeSound(
      first.gate,
      SAMSUNG,
      [feedTrade(100_000, 2_000, now + 800)],
      now + 800,
      BASE_TIERS,
      1,
    );
    expect(same.cue).toBeNull();

    const higher = gateTradeSound(
      first.gate,
      SAMSUNG,
      [feedTrade(100_000, 3_000, now + 900)],
      now + 900,
      BASE_TIERS,
      1,
    );
    expect(higher.cue?.tier).toBe(3);

    const afterCooldown = gateTradeSound(
      higher.gate,
      SAMSUNG,
      [feedTrade(100_000, 400, now + 900 + SYMBOL_COOLDOWN_MS)],
      now + 900 + SYMBOL_COOLDOWN_MS,
      BASE_TIERS,
      1,
    );
    expect(afterCooldown.cue?.tier).toBe(1);
  });

  test("주문 소리 뒤 300ms 동안은 체결 소리를 건너뛴다", () => {
    const now = 1_700_000_000_000;
    const gateWithOrder = { ...EMPTY_SOUND_GATE, lastOrderAt: now };

    expect(
      gateTradeSound(
        gateWithOrder,
        SAMSUNG,
        [feedTrade(100_000, 4_000, now + ORDER_SOUND_PRIORITY_MS - 1)],
        now + ORDER_SOUND_PRIORITY_MS - 1,
        BASE_TIERS,
        1,
      ).cue,
    ).toBeNull();

    expect(
      gateTradeSound(
        gateWithOrder,
        SAMSUNG,
        [feedTrade(100_000, 4_000, now + ORDER_SOUND_PRIORITY_MS)],
        now + ORDER_SOUND_PRIORITY_MS,
        BASE_TIERS,
        1,
      ).cue?.tier,
    ).toBe(3);
  });
});
