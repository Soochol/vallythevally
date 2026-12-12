import { describe, expect, test } from "vitest";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DEFAULT_TRADE_HIGHLIGHT } from "../../layout/windows/tradeHighlight";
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
const BASE_THRESHOLD = DEFAULT_TRADE_HIGHLIGHT.thresholdWon;

const feedTrade = (price: number, qty: number, nowMs: number, ageMs = 0): FeedTrade => ({
  t: (nowMs - ageMs) / 1_000,
  price,
  qty,
  venue: "krx",
  strength: 100,
});

describe("체결 소리 톤과 미리 듣기 시퀀스", () => {
  test("매수·매도 단일 사인 블립 주파수와 게인이 정책과 일치한다", () => {
    expect(TRADE_SOUND_TONES.buy).toEqual([
      { frequency: 1_319, delaySec: 0, durationSec: 0.045, gain: 0.08, type: "sine" },
    ]);
    expect(TRADE_SOUND_TONES.sell).toEqual([
      { frequency: 587, delaySec: 0, durationSec: 0.045, gain: 0.08, type: "sine" },
    ]);
  });

  test("tradeSoundPreviewSteps는 매수·매도 순으로 2개 스텝을 구성한다", () => {
    const preview = tradeSoundPreviewSteps();
    expect(preview).toHaveLength(2);
    expect(preview[0]!.frequency).toBe(1_319);
    expect(preview[1]!.frequency).toBe(587);
    expect(preview[1]!.delaySec).toBeGreaterThan(preview[0]!.delaySec);
  });
});

describe("gateTradeSound 순수 게이트 규칙", () => {
  test("소리가 꺼져 있거나 기준이 null이면 언제나 null이다", () => {
    const now = 1_700_000_000_000;
    const big = [feedTrade(100_000, 5_000, now)];
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, big, now, BASE_THRESHOLD, false)).toEqual({
      gate: EMPTY_SOUND_GATE,
      cue: null,
    });
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, big, now, null, true)).toEqual({
      gate: EMPTY_SOUND_GATE,
      cue: null,
    });
  });

  test("한 묶음에서는 기준 이상 체결 중 금액이 가장 큰 체결 하나만 본다", () => {
    const now = 1_700_000_000_000;
    const batch = [
      feedTrade(100_000, 400, now),
      feedTrade(100_000, -3_500, now),
      feedTrade(100_000, 1_500, now),
    ];
    const result = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, batch, now, BASE_THRESHOLD, true);
    expect(result.cue).toEqual({
      symbol: SAMSUNG,
      side: "sell",
      amountWon: 350_000_000,
    });
  });

  test("기준 미만·방향 없는 체결(qty=0)·5초 넘게 지난 체결은 울리지 않는다", () => {
    const now = 1_700_000_000_000;
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 299, now)], now, BASE_THRESHOLD, true).cue).toBeNull();
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 0, now)], now, BASE_THRESHOLD, true).cue).toBeNull();
    expect(
      gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS + 1)], now, BASE_THRESHOLD, true).cue,
    ).toBeNull();
    expect(
      gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS)], now, BASE_THRESHOLD, true).cue?.amountWon,
    ).toBe(400_000_000);

    const mixed = [
      feedTrade(100_000, 5_000, now, MAX_TRADE_AGE_MS + 500),
      feedTrade(100_000, 1_200, now, 100),
    ];
    expect(gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, mixed, now, BASE_THRESHOLD, true).cue).toEqual({
      symbol: SAMSUNG,
      side: "buy",
      amountWon: 120_000_000,
    });
  });

  test("전역 최소 간격 250ms 안 두 번째 체결은 큐에 넣지 않고 버린다", () => {
    const now = 1_700_000_000_000;
    const first = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 1_000, now)], now, BASE_THRESHOLD, true);
    expect(first.cue?.amountWon).toBe(100_000_000);

    const tooSoon = gateTradeSound(
      first.gate,
      HYNIX,
      [feedTrade(100_000, 4_000, now + GLOBAL_MIN_GAP_MS - 1)],
      now + GLOBAL_MIN_GAP_MS - 1,
      BASE_THRESHOLD,
      true,
    );
    expect(tooSoon.cue).toBeNull();
    expect(tooSoon.gate).toBe(first.gate);

    const afterGap = gateTradeSound(
      tooSoon.gate,
      HYNIX,
      [feedTrade(100_000, 4_000, now + GLOBAL_MIN_GAP_MS)],
      now + GLOBAL_MIN_GAP_MS,
      BASE_THRESHOLD,
      true,
    );
    expect(afterGap.cue).toEqual({
      symbol: HYNIX,
      side: "buy",
      amountWon: 400_000_000,
    });
  });

  test("같은 종목 1.5초 쿨다운 중에는 버리고 쿨다운 이후 다시 통과시킨다", () => {
    const now = 1_700_000_000_000;
    const first = gateTradeSound(EMPTY_SOUND_GATE, SAMSUNG, [feedTrade(100_000, 1_000, now)], now, BASE_THRESHOLD, true);
    expect(first.cue?.amountWon).toBe(100_000_000);

    const duringCooldown = gateTradeSound(
      first.gate,
      SAMSUNG,
      [feedTrade(100_000, 3_000, now + SYMBOL_COOLDOWN_MS - 1)],
      now + SYMBOL_COOLDOWN_MS - 1,
      BASE_THRESHOLD,
      true,
    );
    expect(duringCooldown.cue).toBeNull();

    const afterCooldown = gateTradeSound(
      duringCooldown.gate,
      SAMSUNG,
      [feedTrade(100_000, 400, now + SYMBOL_COOLDOWN_MS)],
      now + SYMBOL_COOLDOWN_MS,
      BASE_THRESHOLD,
      true,
    );
    expect(afterCooldown.cue?.amountWon).toBe(40_000_000);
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
        BASE_THRESHOLD,
        true,
      ).cue,
    ).toBeNull();

    expect(
      gateTradeSound(
        gateWithOrder,
        SAMSUNG,
        [feedTrade(100_000, 4_000, now + ORDER_SOUND_PRIORITY_MS)],
        now + ORDER_SOUND_PRIORITY_MS,
        BASE_THRESHOLD,
        true,
      ).cue?.amountWon,
    ).toBe(400_000_000);
  });
});
