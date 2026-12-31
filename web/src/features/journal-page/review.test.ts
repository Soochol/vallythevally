import { describe, expect, it } from "vitest";
import { isReviewed, nextUnreviewed } from "./review";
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

  it("다음 복기 안 한 매매는 지금 자리 뒤부터 돌아서 찾는다", () => {
    expect(nextUnreviewed(trades, "a", (item) => item.id === "c")?.id).toBe("b");
    expect(nextUnreviewed(trades, "a", () => true)).toBeNull();
  });
});
