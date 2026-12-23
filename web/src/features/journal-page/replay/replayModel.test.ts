import { describe, expect, it } from "vitest";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { replayStatus, replayWindow, tradeAsOf } from "./replayModel";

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
