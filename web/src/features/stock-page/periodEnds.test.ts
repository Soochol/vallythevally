import { describe, expect, it } from "vitest";
import type { KstDate } from "../../api/generated/KstDate";
import { periodEnds, periodKey, unitOf } from "./periodEnds";

const DATES: readonly KstDate[] = ["2025-12-30", "2026-01-02", "2026-03-31", "2026-04-01", "2026-04-02"];

describe("periodEnds", () => {
  it("월, 분기, 연도마다 마지막 거래일을 고른다", () => {
    expect(periodEnds(DATES, "month")).toEqual([0, 1, 2, 4]);
    expect(periodEnds(DATES, "quarter")).toEqual([0, 2, 4]);
    expect(periodEnds(DATES, "year")).toEqual([0, 4]);
  });

  it("기간이 길수록 큰 단위를 쓴다", () => {
    expect(["3m", "1y", "3y", "5y"].map((range) => unitOf(range as Parameters<typeof unitOf>[0]))).toEqual(["month", "month", "quarter", "year"]);
    expect(periodKey("2026-04-02", "quarter")).toBe("26.2Q");
  });
});
