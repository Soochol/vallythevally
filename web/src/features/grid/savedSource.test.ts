import { describe, expect, it } from "vitest";
import type { BarsPage } from "../../api/generated/BarsPage";
import { probeDelaySeconds, signalDelaySeconds } from "../../lib/backoff";
import { originOf, savedBadgeText, savedDetailLines, savedInfoOf, stalestOrigin, withoutCurrent } from "./savedSource";

const page = (extra: Record<string, unknown> = {}): BarsPage => ({ bars: [], current: null, nextBefore: null, ...extra }) as unknown as BarsPage;

describe("originOf", () => {
  it("모르는 값과 빈 값은 키움으로 본다", () => {
    expect(originOf(page())).toBe("kiwoom");
    expect(originOf(page({ source: "" }))).toBe("kiwoom");
    expect(originOf(page({ source: "mystery" }))).toBe("kiwoom");
    expect(originOf(page({ source: null }))).toBe("kiwoom");
  });

  it("saved와 kis를 알아본다", () => {
    expect(originOf(page({ source: "saved" }))).toBe("saved");
    expect(originOf(page({ source: "kis" }))).toBe("kis");
  });
});

describe("stalestOrigin", () => {
  it("저장 자료가 한 쪽이라도 섞이면 저장 자료 배지를 보인다", () => {
    expect(stalestOrigin(["kiwoom", "saved"])).toBe("saved");
    expect(stalestOrigin(["kiwoom", "kis"])).toBe("kis");
    expect(stalestOrigin(["kis", "saved", "kiwoom"])).toBe("saved");
  });

  it("아무것도 없으면 키움", () => {
    expect(stalestOrigin([])).toBe("kiwoom");
  });
});

describe("savedInfoOf", () => {
  it("엉뚱한 형식은 비운다", () => {
    expect(savedInfoOf(page({ closedThrough: 20261204, asOf: "x", coverageFrom: Number.NaN, venueBasis: "??" }))).toEqual({ closedThrough: null, asOf: null, coverageFrom: null, venueBasis: null });
  });

  it("올바른 값은 그대로 둔다", () => {
    expect(savedInfoOf(page({ closedThrough: "2026-12-04", asOf: 1_796_000_000, coverageFrom: 1_790_000_000, venueBasis: "krx" }))).toEqual({
      closedThrough: "2026-12-04",
      asOf: 1_796_000_000,
      coverageFrom: 1_790_000_000,
      venueBasis: "krx",
    });
  });
});

describe("withoutCurrent", () => {
  it("현재 봉을 비운다", () => {
    const current = { t: 1, o: 1, h: 1, l: 1, c: 1, v: 1 };
    expect(withoutCurrent(page({ current })).current).toBeNull();
  });

  it("이미 비었으면 같은 객체를 돌려준다", () => {
    const empty = page();
    expect(withoutCurrent(empty)).toBe(empty);
  });
});

describe("savedBadgeText", () => {
  it("마감일과 KRX 기준을 붙인다", () => {
    expect(savedBadgeText({ closedThrough: "2026-12-04", asOf: null, coverageFrom: null, venueBasis: "krx" })).toBe("저장 자료 · 12/04(금) 마감 · KRX 기준");
  });

  it("모르는 필드는 건너뛴다", () => {
    expect(savedBadgeText(null)).toBe("저장 자료");
    expect(savedBadgeText({ closedThrough: null, asOf: null, coverageFrom: null, venueBasis: "combined" })).toBe("저장 자료");
  });
});

describe("savedDetailLines", () => {
  const info = { closedThrough: "2026-12-04", asOf: 1_796_000_000, coverageFrom: 1_790_000_000, venueBasis: "krx" } as const;

  it("실시간 아님, 오늘 봉 없음, 다음 확인 시각을 알린다", () => {
    const text = savedDetailLines({ origin: "saved", saved: info, nextCheckAt: 1_000_090 }, 1_000_000).join("\n");
    expect(text).toContain("실시간이 아닙니다");
    expect(text).toContain("오늘 진행 중인 봉은 없습니다");
    expect(text).toContain("저장 시각");
    expect(text).toContain("다음 확인 2분 뒤");
  });

  it("다음 확인 시각이 없으면 복구 시 자동으로 받는다고 알린다", () => {
    expect(savedDetailLines({ origin: "saved", saved: null, nextCheckAt: null }, 0).join("\n")).toContain("자동으로 새로 받습니다");
  });
});

describe("지연 계산", () => {
  it("점검 중 확인 간격은 30초에서 5분까지 늘고 ±20% 안에 든다", () => {
    expect(probeDelaySeconds(0, () => 0.5)).toBe(30);
    expect(probeDelaySeconds(1, () => 0.5)).toBe(60);
    expect(probeDelaySeconds(9, () => 0.5)).toBe(300);
    expect(probeDelaySeconds(0, () => 0)).toBeCloseTo(24);
    expect(probeDelaySeconds(0, () => 1)).toBeCloseTo(36);
  });

  it("복구 신호 뒤 새로 받기는 0~20초 안에 흩어진다", () => {
    expect(signalDelaySeconds(() => 0)).toBe(0);
    expect(signalDelaySeconds(() => 0.999)).toBeLessThan(20);
  });
});
