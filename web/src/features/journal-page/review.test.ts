import { describe, expect, it } from "vitest";
import { appendToMemo, isReviewed, nextUnreviewed, observations } from "./review";
import type { JournalTrade } from "./journalTypes";

const trade = (id: string, exitDay: string, exitMin: number, net: number) =>
  ({ id, exitDay, exitMin, net, gross: net }) as unknown as JournalTrade;

const trades = [trade("b", "2026-07-20", 600, -500), trade("a", "2026-07-20", 540, 1000), trade("c", "2026-07-22", 540, 300)];

describe("복기 보조", () => {
  it("사용자가 메모나 태그를 남긴 매매만 복기한 매매다", () => {
    const tagged = { defaultTags: ["당일"] } as unknown as JournalTrade;
    expect(isReviewed(tagged, undefined)).toBe(false);
    expect(isReviewed(tagged, { memo: "  ", tags: ["당일"] })).toBe(false);
    expect(isReviewed(tagged, { memo: "", tags: [] })).toBe(false);
    expect(isReviewed(tagged, { memo: "메모", tags: ["당일"] })).toBe(true);
    expect(isReviewed(tagged, { memo: "", tags: ["당일", "추격매수"] })).toBe(true);
  });

  it("메모에는 같은 줄을 두 번 넣지 않고 적던 글을 지우지 않는다", () => {
    expect(appendToMemo("", "한 줄")).toBe("한 줄");
    expect(appendToMemo("적던 글\n", "한 줄")).toBe("적던 글\n한 줄");
    expect(appendToMemo("적던 글\n한 줄", "한 줄")).toBe("적던 글\n한 줄");
  });

  it("가격으로 잰 팔 때의 수익률은 비용을 빼기 전이라고 적는다", () => {
    const held = { code: "005930", buys: [], sells: [], avgBuy: 100, avgSell: 101, afterBuy: { low: -1, high: 4 }, exitRet: 1 } as unknown as JournalTrade;
    expect(observations(held, [], [], "1", "7월", true)).toEqual(["산 뒤 5분 안에 +4.00%, 판 값은 +1.00% (비용 빼기 전)"]);
  });

  it("다음 복기 안 한 매매는 지금 자리 뒤부터 돌아서 찾는다", () => {
    expect(nextUnreviewed(trades, "a", (item) => item.id === "c")?.id).toBe("b");
    expect(nextUnreviewed(trades, "a", () => true)).toBeNull();
  });
});
