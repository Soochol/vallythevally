import { describe, expect, it } from "vitest";
import { marketSession } from "./marketSession";

const kst = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

describe("marketSession", () => {
  it("평일 KST 구간 경계를 가른다", () => {
    expect(marketSession(kst("2026-11-27T07:59:59"))).toBe("장 마감");
    expect(marketSession(kst("2026-11-27T08:00:00"))).toBe("장전");
    expect(marketSession(kst("2026-11-27T08:49:59"))).toBe("장전");
    expect(marketSession(kst("2026-11-27T08:50:00"))).toBe("장전 동시호가");
    expect(marketSession(kst("2026-11-27T08:59:59"))).toBe("장전 동시호가");
    expect(marketSession(kst("2026-11-27T09:00:00"))).toBe("정규장");
    expect(marketSession(kst("2026-11-27T15:19:59"))).toBe("정규장");
    expect(marketSession(kst("2026-11-27T15:20:00"))).toBe("장 마감 동시호가");
    expect(marketSession(kst("2026-11-27T15:29:59"))).toBe("장 마감 동시호가");
    expect(marketSession(kst("2026-11-27T15:30:00"))).toBe("NXT 애프터");
    expect(marketSession(kst("2026-11-27T17:59:59"))).toBe("NXT 애프터");
    expect(marketSession(kst("2026-11-27T18:00:00"))).toBe("NXT 애프터");
    expect(marketSession(kst("2026-11-27T19:59:59"))).toBe("NXT 애프터");
    expect(marketSession(kst("2026-11-27T20:00:00"))).toBe("장 마감");
  });

  it("주말은 하루 종일 장 마감이다", () => {
    expect(marketSession(kst("2026-11-28T10:00:00"))).toBe("장 마감");
    expect(marketSession(kst("2026-11-29T14:00:00"))).toBe("장 마감");
  });
});
