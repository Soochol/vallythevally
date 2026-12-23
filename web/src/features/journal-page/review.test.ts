import { describe, expect, it } from "vitest";
import { appendToMemo, isReviewed, nextUnreviewed, observations, pnlBuckets } from "./review";
import type { JournalTrade } from "./journalTypes";

const trade = (id: string, exitDay: string, exitMin: number, net: number) =>
  ({ id, exitDay, exitMin, net, gross: net }) as unknown as JournalTrade;

const trades = [trade("b", "2026-07-20", 600, -500), trade("a", "2026-07-20", 540, 1000), trade("c", "2026-07-22", 540, 300)];

describe("복기 보조", () => {
  it("메모나 태그가 하나라도 있으면 복기한 매매다", () => {
    expect(isReviewed({ memo: "  ", tags: [] })).toBe(false);
    expect(isReviewed({ memo: "메모", tags: [] })).toBe(true);
    expect(isReviewed({ memo: "", tags: ["스윙"] })).toBe(true);
  });

  it("막대는 하루 보기에서 매매별, 달 보기에서 평일별, 해 보기에서 달별이다", () => {
    const day = pnlBuckets(trades.slice(0, 2), ["2026-07-20", "2026-07-20"], "day", true);
    expect(day.map((bucket) => [bucket.key, bucket.label, bucket.pnl])).toEqual([["a", "09:00", 1000], ["b", "10:00", -500]]);
    const week = pnlBuckets(trades, ["2026-07-20", "2026-07-26"], "week", true);
    expect(week.map((bucket) => bucket.count)).toEqual([2, 0, 1, 0, 0]);
    const year = pnlBuckets(trades, ["2026-01-01", "2026-12-31"], "year", true);
    expect(year.map((bucket) => [bucket.key, bucket.pnl])).toEqual([["2026-07", 800]]);
  });

  it("메모에는 같은 줄을 두 번 넣지 않고 적던 글을 지우지 않는다", () => {
    expect(appendToMemo("", "한 줄")).toBe("한 줄");
    expect(appendToMemo("적던 글\n", "한 줄")).toBe("적던 글\n한 줄");
    expect(appendToMemo("적던 글\n한 줄", "한 줄")).toBe("적던 글\n한 줄");
  });

  it("가격으로 잰 팔 때의 수익률은 비용을 빼기 전이라고 적는다", () => {
    const held = { code: "005930", buys: [], sells: [], avgBuy: 100, avgSell: 101, measuredExcursion: true, mfe: 4, exitRet: 1 } as unknown as JournalTrade;
    expect(observations(held, [], [], "1", "7월", true)).toEqual(["수수료·세금을 빼기 전 값으로, 들고 있는 동안 +4.00%까지 올랐다가 +1.00%에 팔았습니다"]);
  });

  it("다음 복기 안 한 매매는 지금 자리 뒤부터 돌아서 찾는다", () => {
    expect(nextUnreviewed(trades, "a", (item) => item.id === "c")?.id).toBe("b");
    expect(nextUnreviewed(trades, "a", () => true)).toBeNull();
  });
});
