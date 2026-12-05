import { describe, expect, it } from "vitest";
import type { ChartSource } from "./savedSource";
import { badgeOrigin, SECONDARY_BADGE_TEXT, SECONDARY_DETAIL_LINES } from "./sourceBadge";

const source = (origin: ChartSource["origin"]): ChartSource => ({ origin, saved: null, nextCheckAt: null });

describe("badgeOrigin", () => {
  it("저장 > 보조 > 주 순으로 가장 낡은 원천을 보인다", () => {
    expect(badgeOrigin(null, false)).toBe("kiwoom");
    expect(badgeOrigin(null, true)).toBe("kis");
    expect(badgeOrigin(source("kis"), false)).toBe("kis");
    expect(badgeOrigin(source("saved"), false)).toBe("saved");
    expect(badgeOrigin(source("saved"), true)).toBe("saved");
    expect(badgeOrigin(source("kis"), true)).toBe("kis");
  });
});

describe("보조 시세 문구", () => {
  it("증권사 이름과 점검·장애 표현이 없다", () => {
    for (const text of [SECONDARY_BADGE_TEXT, ...SECONDARY_DETAIL_LINES]) expect(text).not.toMatch(/키움|한투|점검|장애/);
  });
});
