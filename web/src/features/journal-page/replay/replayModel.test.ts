import { describe, expect, it } from "vitest";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { replayFocusRange, replayKnowledge, replayStatus, replayWindow, shownPriceRange, tradeAsOf } from "./replayModel";

const DAY = "2026-07-20";
const bar = (minutes: number, c: number): JournalBar => ({ t: minutes * 60, o: c, h: c, l: c, c, v: 1, day: DAY, minutes });
const fill = (side: JournalFill["side"], minutes: number, price: number, qty: number): JournalFill =>
  ({ side, day: DAY, minutes, timeLabel: "", price, qty, orderNo: `${side}-${minutes}`, fillAt: 0 });

const bars = [bar(540, 1000), bar(541, 1100), bar(542, 900), bar(543, 1200), bar(544, 1300)];
const trade = {
  buys: [fill("buy", 540, 1000, 10), fill("buy", 542, 900, 10)],
  sells: [fill("sell", 543, 1200, 20)],
  avgSell: 1200,
  exitRet: 26.3,
  gross: 5000,
} as unknown as JournalTrade;

describe("다시 보기", () => {
  it("산 봉에서 시작해 판 뒤 남은 봉까지 보여 준다", () => {
    expect(replayWindow(trade, bars, "1")).toEqual({ entry: 0, exit: 3, end: 4 });
    expect(replayWindow(trade, bars, "D")).toBeNull();
    expect(replayWindow(trade, [], "1")).toBeNull();
  });

  it("아직 오지 않은 체결은 넣지 않고 그 봉의 종가로 손익을 센다", () => {
    const early = tradeAsOf(trade, bars, "1", 1)!;
    expect([early.buys.length, early.sells.length, early.qty, early.gross]).toEqual([1, 0, 10, 1000]);
  });

  it("지금 보는 자리에 맞는 말을 고른다", () => {
    expect(replayStatus(trade, bars, "1", 1)).toEqual({ lead: "이때 팔았다면", percent: 10, won: 1000 });
    expect(replayStatus(trade, bars, "1", 3)).toEqual({ lead: "여기서 팔았습니다", percent: 26.3, won: 5000 });
    expect(replayStatus(trade, bars, "1", 4).lead).toBe("판 값보다");
  });
});

describe("다시 보기에서 아직 오지 않은 것", () => {
  const long = Array.from({ length: 20 }, (_, index) => bar(540 + index, 1000 + index));

  it("마지막으로 판 봉 전에는 판 것을 모르고, 산 뒤 5분은 그 봉까지 가야 안다", () => {
    const quick = { ...trade, buys: [fill("buy", 540, 1000, 10)], sells: [fill("sell", 542, 1002, 10)] } as JournalTrade;
    expect(replayKnowledge(quick, long, "1", 1)).toEqual({ sold: false, afterBuy: false });
    expect(replayKnowledge(quick, long, "1", 2)).toEqual({ sold: true, afterBuy: false });
    expect(replayKnowledge(quick, long, "1", 5)).toEqual({ sold: true, afterBuy: true });
  });

  it("값 축은 보이는 봉 가운데 지난 봉으로만 잰다", () => {
    const spiked = [...bars.slice(0, 3), { ...bars[3]!, h: 150_000 }, bars[4]!];
    expect(shownPriceRange(spiked, { from: 0, to: 4 }, bars[2]!.t)).toEqual({ minValue: 900, maxValue: 1100 });
  });

  it("시작할 때는 산 봉 앞의 봉이 너비의 3분의 2쯤을 채운다", () => {
    const range = replayFocusRange(300, 90);
    expect([(300 - range.from) / (range.to - range.from), range.to - range.from]).toEqual([2 / 3, 90]);
  });
});
