import { describe, expect, it } from "vitest";
import { type ChartMoment, drawsRealtime, followsMarket, hidesToday, showsNow } from "./chartMoment";

const LIVE: ChartMoment = { bars: "live", past: false, cutoffHeld: false, jumped: false };

describe("차트가 보여 주는 시점", () => {
  it.each<[string, Partial<ChartMoment>, { now: boolean; realtime: boolean; market: boolean; hidden: boolean }]>([
    ["실시간", {}, { now: true, realtime: true, market: true, hidden: false }],
    ["기준일 봉을 기다리는 동안", { cutoffHeld: true }, { now: true, realtime: false, market: true, hidden: false }],
    ["일봉 과거 보기", { past: true, cutoffHeld: true }, { now: false, realtime: false, market: true, hidden: true }],
    ["분봉 바로가기 모드", { past: true, jumped: true }, { now: false, realtime: true, market: false, hidden: true }],
    ["저장된 봉", { bars: "saved" }, { now: false, realtime: false, market: true, hidden: false }],
    ["호가 복기", { bars: "replay" }, { now: false, realtime: false, market: false, hidden: true }],
  ])("%s", (_, change, { now, realtime, market, hidden }) => {
    const moment = { ...LIVE, ...change };
    expect({ now: showsNow(moment), realtime: drawsRealtime(moment), market: followsMarket(moment), hidden: hidesToday(moment) }).toEqual({ now, realtime, market, hidden });
  });
});
