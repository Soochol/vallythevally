import { describe, expect, test } from "vitest";
import type { FeedTrade } from "../api/generated/FeedTrade";
import { DEFAULT_TRADE_HIGHLIGHT } from "../layout/windows/tradeHighlight";
import {
  audibleTradeSides,
  MAX_TRADE_AGE_MS,
  ORDER_SOUND_PRIORITY_MS,
  TRADE_SOUND_TONES,
  tradeSoundPreviewSteps,
} from "./tradeSoundGate";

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

describe("audibleTradeSides 순수 규칙", () => {
  const now = 1_700_000_000_000;
  const NO_ORDER_SOUND = Number.NEGATIVE_INFINITY;

  test("한 묶음의 기준 이상 체결을 건마다 들어온 순서대로 방향으로 낸다", () => {
    const batch = [
      feedTrade(100_000, 400, now),
      feedTrade(100_000, -3_500, now),
      feedTrade(100_000, 299, now),
      feedTrade(100_000, 300, now),
      feedTrade(100_000, 300, now),
    ];
    expect(audibleTradeSides(batch, now, BASE_THRESHOLD, NO_ORDER_SOUND)).toEqual(["buy", "sell", "buy", "buy"]);
  });

  test("기준이 null이면 울리지 않는다", () => {
    expect(audibleTradeSides([feedTrade(100_000, 5_000, now)], now, null, NO_ORDER_SOUND)).toEqual([]);
  });

  test("기준 미만·방향 없는 체결(qty=0)·5초 넘게 지난 체결은 울리지 않는다", () => {
    const sidesOf = (trade: FeedTrade) => audibleTradeSides([trade], now, BASE_THRESHOLD, NO_ORDER_SOUND);
    expect(sidesOf(feedTrade(100_000, 299, now))).toEqual([]);
    expect(sidesOf(feedTrade(100_000, 0, now))).toEqual([]);
    expect(sidesOf(feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS + 1))).toEqual([]);
    expect(sidesOf(feedTrade(100_000, 4_000, now, MAX_TRADE_AGE_MS))).toEqual(["buy"]);
  });

  test("주문 소리 뒤 300ms 동안은 체결 소리를 건너뛴다", () => {
    const trades = [feedTrade(100_000, 4_000, now)];
    expect(audibleTradeSides(trades, now, BASE_THRESHOLD, now - ORDER_SOUND_PRIORITY_MS + 1)).toEqual([]);
    expect(audibleTradeSides(trades, now, BASE_THRESHOLD, now - ORDER_SOUND_PRIORITY_MS)).toEqual(["buy"]);
  });
});
