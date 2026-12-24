import { describe, expect, test } from "vitest";
import { formerChartAddressTarget, resolvePage } from "./currentPage";

describe("resolvePage", () => {
  test("데스크톱의 첫 주소는 시장이고 차트는 /chart다", () => {
    expect(resolvePage("/", true)).toBe("home");
    expect(resolvePage("/chart", true)).toBe("workspace");
  });

  test("휴대폰의 첫 주소는 하단 메뉴 화면을 여는 작업 영역이다", () => {
    expect(resolvePage("/", false)).toBe("workspace");
    expect(resolvePage("/chart", false)).toBe("workspace");
    expect(resolvePage("/heatmap", false)).toBe("heatmap");
  });
});

describe("formerChartAddressTarget", () => {
  test.each(["?symbol=005930", "?symbol=005930&venue=krx&period=5m", "?period=D"])("예전 차트 주소 /%s는 /chart로 넘긴다", (search) => {
    expect(formerChartAddressTarget("home", search)).toBe(`/chart${search}`);
  });

  test.each(["", "?view=breadth", "?period=60&unit=week", "?period=5y"])("시장 주소 /%s는 그대로 둔다", (search) => {
    expect(formerChartAddressTarget("home", search)).toBeNull();
  });

  test("시장이 아닌 화면의 종목은 건드리지 않는다", () => {
    expect(formerChartAddressTarget("workspace", "?symbol=005930")).toBeNull();
  });
});
