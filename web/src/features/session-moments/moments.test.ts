import { describe, expect, it } from "vitest";
import { closeSummary, flashStrengthOf, momentOnEnter, regularOpenCountdown } from "./moments";
import { marketSession } from "../../lib/marketSession";

const kst = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);
const countdownAt = (iso: string) => regularOpenCountdown(kst(iso), marketSession(kst(iso)));

describe("regularOpenCountdown", () => {
  it("08:59:49까지는 없고 08:59:50부터 10으로 시작해 08:59:59에 1이다", () => {
    expect(countdownAt("2026-11-27T08:59:49")).toBeNull();
    expect(countdownAt("2026-11-27T08:59:50")).toBe(10);
    expect(countdownAt("2026-11-27T08:59:55")).toBe(5);
    expect(countdownAt("2026-11-27T08:59:59")).toBe(1);
  });

  it("09:00:00에는 정규장이라 없다", () => {
    expect(countdownAt("2026-11-27T09:00:00")).toBeNull();
  });

  it("주말에는 없다", () => {
    expect(countdownAt("2026-11-28T08:59:55")).toBeNull();
  });
});

describe("momentOnEnter", () => {
  it("장전 동시호가에서 정규장으로 넘어갈 때 장 시작이다", () => {
    expect(momentOnEnter("장전 동시호가", "정규장")).toBe("regular-open");
  });

  it("두 동시호가 진입은 안내 순간이다", () => {
    expect(momentOnEnter("장전", "장전 동시호가")).toBe("auction");
    expect(momentOnEnter("정규장", "장 마감 동시호가")).toBe("auction");
  });

  it("장 마감 동시호가가 끝나면 마감 순간이다", () => {
    expect(momentOnEnter("장 마감 동시호가", "NXT 애프터")).toBe("regular-close");
  });

  it("그 밖의 전환과 같은 구간은 순간이 아니다", () => {
    expect(momentOnEnter("NXT 애프터", "장 마감")).toBeNull();
    expect(momentOnEnter("장 마감", "장전")).toBeNull();
    expect(momentOnEnter("정규장", "정규장")).toBeNull();
  });
});

describe("flashStrengthOf", () => {
  it("장 마감은 끄고 NXT 애프터는 절반이며 나머지는 그대로다", () => {
    expect(flashStrengthOf("장 마감")).toBe("off");
    expect(flashStrengthOf("NXT 애프터")).toBe("soft");
    expect(flashStrengthOf("정규장")).toBe("normal");
    expect(flashStrengthOf("장전 동시호가")).toBe("normal");
  });
});

describe("closeSummary", () => {
  it("상승·하락 수와 가장 많이 오른 종목을 한 줄로 만든다", () => {
    const rows = [
      { name: "삼성전자", changeRate: 1.59 },
      { name: "SK하이닉스", changeRate: 2.01 },
      { name: "카카오", changeRate: -0.58 },
      { name: "네이버", changeRate: 0 },
    ];
    expect(closeSummary(rows)).toBe("장 마감 · 관심종목 상승 2 · 하락 1 · 가장 많이 오른 SK하이닉스 +2.01%");
  });

  it("오른 종목이 없으면 가장 많이 오른 종목을 빼고 시세가 없으면 만들지 않는다", () => {
    expect(closeSummary([{ name: "카카오", changeRate: -0.58 }])).toBe("장 마감 · 관심종목 상승 0 · 하락 1");
    expect(closeSummary([])).toBeNull();
  });
});
