import { describe, expect, test } from "vitest";
import { denserTier, indicatorRowsFoldable, indicatorRowsFolded, legendTier } from "./legendProjection";

const measured = (chartWidth: number, paneHeight: number, phone = false) => legendTier({ chartWidth, paneHeight, phone });

describe("범례 단계", () => {
  test("데스크톱 320px 이상 칸은 크기와 패널 높이에 관계없이 압축 단계로 통일한다", () => {
    expect(measured(1440, 600)).toBe("compact");
    expect(measured(480, 300)).toBe("compact");
    expect(measured(479, 600)).toBe("compact");
    expect(measured(1440, 299)).toBe("compact");
    expect(measured(320, 600)).toBe("compact");
  });

  test("칸 폭이 320px 미만이면 최소이고 가격 패널 높이와 무관하다", () => {
    expect(measured(319, 600)).toBe("minimal");
    expect(measured(280, 100)).toBe("minimal");
  });

  test("휴대폰은 칸 크기와 무관하게 최소로 고정한다", () => {
    expect(measured(1440, 900, true)).toBe("minimal");
    expect(measured(390, 500, true)).toBe("minimal");
  });

  test("더 촘촘한 단계는 압축 다음 최소이고 최소 다음은 없다", () => {
    expect(denserTier("compact")).toBe("minimal");
    expect(denserTier("minimal")).toBeNull();
  });

  test("같은 칸 크기는 항상 같은 단계다", () => {
    const first = Array.from({ length: 10 }, () => measured(640, 420));
    expect(new Set(first).size).toBe(1);
  });
});

describe("지표 줄 접기", () => {
  test("가격 패널 지표가 하나 이상이면 개수와 무관하게 접기·펴기 버튼이 노출된다", () => {
    expect(indicatorRowsFoldable(0)).toBe(false);
    expect(indicatorRowsFoldable(-1)).toBe(false);
    expect(indicatorRowsFoldable(1)).toBe(true);
    expect(indicatorRowsFoldable(2)).toBe(true);
    expect(indicatorRowsFoldable(3)).toBe(true);
    expect(indicatorRowsFoldable(4)).toBe(true);
    expect(indicatorRowsFoldable(7)).toBe(true);
  });

  test("압축 단계는 가격 패널 지표가 하나 이상이면 개수와 무관하게 펼침 고정 설정을 따른다", () => {
    expect(indicatorRowsFolded("compact", 0, false)).toBe(false);
    expect(indicatorRowsFolded("compact", 0, true)).toBe(false);
    expect(indicatorRowsFolded("compact", 1, false)).toBe(true);
    expect(indicatorRowsFolded("compact", 2, false)).toBe(true);
    expect(indicatorRowsFolded("compact", 3, false)).toBe(true);
    expect(indicatorRowsFolded("compact", 4, false)).toBe(true);
    expect(indicatorRowsFolded("compact", 7, false)).toBe(true);
    expect(indicatorRowsFolded("compact", 1, true)).toBe(false);
    expect(indicatorRowsFolded("compact", 2, true)).toBe(false);
    expect(indicatorRowsFolded("compact", 3, true)).toBe(false);
    expect(indicatorRowsFolded("compact", 4, true)).toBe(false);
    expect(indicatorRowsFolded("compact", 7, true)).toBe(false);
  });

  test("최소 단계는 지표가 하나라도 있으면 접고 펼침 고정도 따르지 않는다", () => {
    expect(indicatorRowsFolded("minimal", 1, true)).toBe(true);
    expect(indicatorRowsFolded("minimal", 3, true)).toBe(true);
    expect(indicatorRowsFolded("minimal", 7, false)).toBe(true);
    expect(indicatorRowsFolded("minimal", 0, false)).toBe(false);
    expect(indicatorRowsFolded("minimal", 0, true)).toBe(false);
  });
});
