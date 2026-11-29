import type { ISeriesApi, SeriesType } from "lightweight-charts";
import { describe, expect, test } from "vitest";
import { type DrawingTarget, type PanelResolution, parseDrawingPanel, resolvePanel } from "./panelTarget";
import type { DrawingPanel } from "./types";

const dummySeries = {} as ISeriesApi<SeriesType>;

function target(overrides: Partial<DrawingTarget> & Pick<DrawingTarget, "key" | "indicator" | "scale">): DrawingTarget {
  return {
    paneIndex: overrides.key === "price" ? 0 : 1,
    series: dummySeries,
    bounds: { top: 0, height: 100 },
    state: "shown",
    format: String,
    magnet: () => [],
    label: overrides.key,
    ...overrides,
  };
}

const priceTarget = target({ key: "price", indicator: null, scale: null, paneIndex: 0, label: "가격" });
const rsiFirst = target({ key: "rsi-1", indicator: "rsi", scale: "bound_0_100", paneIndex: 1, label: "RSI(14)" });
const rsiSecond = target({ key: "rsi-2", indicator: "rsi", scale: "bound_0_100", paneIndex: 2, label: "RSI(7)" });
const rsiHidden = target({ key: "rsi-hidden", indicator: "rsi", scale: "bound_0_100", paneIndex: 1, state: "hidden" });
const rsiCollapsed = target({ key: "rsi-collapsed", indicator: "rsi", scale: "bound_0_100", paneIndex: 1, state: "collapsed" });
const macdTarget = target({ key: "macd-1", indicator: "macd", scale: "oscillator_zero", paneIndex: 1 });
const flowWon = target({ key: "flow-1", indicator: "foreignFlow", scale: "flow_won", paneIndex: 1 });
const flowShares = target({ key: "flow-2", indicator: "foreignFlow", scale: "flow_shares", paneIndex: 2 });

describe("parseDrawingPanel", () => {
  test("알려진 지표와 축 도메인은 타입이 좁혀진 DrawingPanelRef를 돌려준다", () => {
    expect(parseDrawingPanel({ indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-1" })).toEqual({
      indicator: "rsi",
      scale: "bound_0_100",
      indicatorId: "rsi-1",
    });

    expect(parseDrawingPanel({ indicator: "macd", scale: "oscillator_zero", indicatorId: null })).toEqual({
      indicator: "macd",
      scale: "oscillator_zero",
      indicatorId: null,
    });
  });

  test("알지 못하는 지표나 축 도메인은 가격 패널로 폴백하지 않고 unknown을 돌려준다", () => {
    expect(parseDrawingPanel({ indicator: "future_osc", scale: "bound_0_100", indicatorId: "f-1" })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "rsi", scale: "future_scale", indicatorId: "rsi-1" })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "future_osc", scale: "future_scale", indicatorId: null })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "toString", scale: "bound_0_100", indicatorId: null })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "constructor", scale: "bound_0_100", indicatorId: null })).toBe("unknown");
  });
});

describe("resolvePanel", () => {
  const cases: readonly {
    name: string;
    panel: DrawingPanel | undefined;
    targets: readonly DrawingTarget[];
    expected: PanelResolution;
  }[] = [
    {
      name: "panel이 undefined이면 가격 타깃을 shown으로 돌려준다",
      panel: undefined,
      targets: [priceTarget, rsiFirst],
      expected: { kind: "shown", target: priceTarget },
    },
    {
      name: "panel이 undefined인데 가격 타깃이 없으면 missing을 돌려준다",
      panel: undefined,
      targets: [rsiFirst],
      expected: { kind: "missing" },
    },
    {
      name: "알지 못하는 지표 종류는 가격 패널로 폴백하지 않고 missing을 돌려준다",
      panel: { indicator: "future_osc", scale: "bound_0_100", indicatorId: "f-1" },
      targets: [priceTarget, rsiFirst],
      expected: { kind: "missing" },
    },
    {
      name: "알지 못하는 축 도메인은 missing을 돌려준다",
      panel: { indicator: "rsi", scale: "future_scale", indicatorId: "rsi-1" },
      targets: [priceTarget, rsiFirst],
      expected: { kind: "missing" },
    },
    {
      name: "indicatorId와 indicator가 모두 일치하면 같은 종류의 앞선 타깃보다 해당 타깃을 우선 선택한다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-2" },
      targets: [priceTarget, rsiFirst, rsiSecond],
      expected: { kind: "shown", target: rsiSecond },
    },
    {
      name: "indicatorId가 일치하지 않으면 같은 indicator와 scale의 첫 번째 타깃으로 폴백한다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-deleted" },
      targets: [priceTarget, rsiFirst, rsiSecond],
      expected: { kind: "shown", target: rsiFirst },
    },
    {
      name: "indicatorId가 null이면 같은 indicator와 scale의 첫 번째 타깃을 선택한다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: null },
      targets: [priceTarget, rsiFirst, rsiSecond],
      expected: { kind: "shown", target: rsiFirst },
    },
    {
      name: "indicatorId는 같지만 indicator 종류가 다르면 ID 일치로 보지 않고 indicator+scale 폴백을 쓴다",
      panel: { indicator: "macd", scale: "oscillator_zero", indicatorId: "rsi-1" },
      targets: [priceTarget, rsiFirst, macdTarget],
      expected: { kind: "shown", target: macdTarget },
    },
    {
      name: "indicator는 같지만 scale이 다르고 indicatorId도 일치하지 않으면 missing을 돌려준다",
      panel: { indicator: "foreignFlow", scale: "flow_shares", indicatorId: "flow-deleted" },
      targets: [priceTarget, flowWon],
      expected: { kind: "missing" },
    },
    {
      name: "scale이 일치하는 타깃이 뒤에 있으면 indicator+scale 폴백이 그 타깃을 고른다",
      panel: { indicator: "foreignFlow", scale: "flow_shares", indicatorId: null },
      targets: [priceTarget, flowWon, flowShares],
      expected: { kind: "shown", target: flowShares },
    },
    {
      name: "ID로 일치한 타깃이 hidden이면 뒤의 shown 타깃으로 넘어가지 않고 indicatorHidden을 돌려준다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-hidden" },
      targets: [priceTarget, rsiHidden, rsiFirst],
      expected: { kind: "hidden", reason: "indicatorHidden", target: rsiHidden },
    },
    {
      name: "폴백으로 먼저 일치한 타깃이 hidden이면 뒤의 shown 타깃으로 넘어가지 않고 indicatorHidden을 돌려준다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: null },
      targets: [priceTarget, rsiHidden, rsiFirst],
      expected: { kind: "hidden", reason: "indicatorHidden", target: rsiHidden },
    },
    {
      name: "ID로 일치한 타깃이 collapsed이면 뒤의 shown 타깃으로 넘어가지 않고 panelCollapsed를 돌려준다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-collapsed" },
      targets: [priceTarget, rsiCollapsed, rsiFirst],
      expected: { kind: "hidden", reason: "panelCollapsed", target: rsiCollapsed },
    },
    {
      name: "폴백으로 먼저 일치한 타깃이 collapsed이면 뒤의 shown 타깃으로 넘어가지 않고 panelCollapsed를 돌려준다",
      panel: { indicator: "rsi", scale: "bound_0_100", indicatorId: null },
      targets: [priceTarget, rsiCollapsed, rsiFirst],
      expected: { kind: "hidden", reason: "panelCollapsed", target: rsiCollapsed },
    },
    {
      name: "일치하는 타깃이 하나도 없으면 missing을 돌려준다",
      panel: { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd-1" },
      targets: [priceTarget, rsiFirst],
      expected: { kind: "missing" },
    },
  ];

  test.each(cases)("$name", ({ panel, targets, expected }) => {
    expect(resolvePanel(panel, targets)).toEqual(expected);
  });
});
