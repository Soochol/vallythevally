import { afterEach, describe, expect, it, vi } from "vitest";
import { windowId } from "../../layout/kinds";
import { type ChartOrderTarget, chartOrderTarget, placeFromChart, registerChartOrderTarget } from "./chartOrderTargets";

const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

function register(id: string, target: Partial<ChartOrderTarget>) {
  const current: { value: ChartOrderTarget } = {
    value: { code: "005930", link: null, accountRef: "a1", accountText: "1234", blockAt: () => null, quantityAt: () => 10, place: vi.fn(), ...target },
  };
  stops.push(registerChartOrderTarget(windowId(id), () => current.value));
  return current;
}

const buy = { side: "buy", price: 70_000, quantity: 10 } as const;

describe("chartOrderTarget", () => {
  it("다른 종목의 호가주문 창은 고르지 않는다", () => {
    register("o1", { code: "000660" });
    expect(chartOrderTarget("005930", null)).toBeNull();
  });

  it("같은 연동 그룹의 창을 먼저 고른다", () => {
    register("o1", { link: "a" });
    register("o2", { link: "b" });
    expect(chartOrderTarget("005930", "b")).toMatchObject({ windowId: "o2", hasRivals: false });
    expect(chartOrderTarget("005930", null)).toMatchObject({ windowId: "o1", hasRivals: true });
  });
});

describe("placeFromChart", () => {
  it("한 창에만 한 번 보낸다", () => {
    const first = register("o1", {});
    const second = register("o2", {});
    expect(placeFromChart(chartOrderTarget("005930", null)!, buy)).toBe("placed");
    expect(first.value.place).toHaveBeenCalledExactlyOnceWith("buy", 70_000);
    expect(second.value.place).not.toHaveBeenCalled();
  });

  it.each([
    ["종목", { code: "000660" }],
    ["표시가 같은 다른 계좌", { accountRef: "a2" }],
    ["수량", { quantityAt: () => 20 }],
    ["주문 가능 상태", { blockAt: () => "잠김" }],
  ] satisfies readonly (readonly [string, Partial<ChartOrderTarget>])[])("메뉴를 연 뒤 %s이 바뀌면 보내지 않는다", (_name, change) => {
    const window = register("o1", {});
    const shown = chartOrderTarget("005930", null)!;
    window.value = { ...window.value, ...change };
    expect(placeFromChart(shown, buy)).toBe("changed");
    expect(window.value.place).not.toHaveBeenCalled();
  });
});
