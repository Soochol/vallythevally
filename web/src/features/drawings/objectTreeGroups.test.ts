import type { ISeriesApi, SeriesType } from "lightweight-charts";
import { describe, expect, test } from "vitest";
import type { DrawingTarget } from "../../chart/drawings/panelTarget";
import type { DrawingBody, DrawingPanel } from "../../chart/drawings/types";
import { groupObjectTreeDrawings } from "./objectTreeGroups";

const dummySeries = {} as ISeriesApi<SeriesType>;

function makeTarget(overrides: Partial<DrawingTarget> & Pick<DrawingTarget, "key" | "indicator" | "scale" | "label">): DrawingTarget {
  return {
    paneIndex: overrides.key === "price" ? 0 : 1,
    series: dummySeries,
    bounds: { top: 0, height: 100 },
    state: "shown",
    format: (v) => v.toFixed(2),
    magnet: () => [],
    ...overrides,
  };
}

function makeDrawing(id: string, price: number, panel?: DrawingPanel): DrawingBody {
  return {
    id,
    symbol: "005930",
    tool: "hline",
    points: [{ t: 1_700_000_000, price }],
    text: null,
    style: {},
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    revision: 1,
    ...(panel ? { panel } : {}),
  };
}

const PRICE = makeTarget({ key: "price", indicator: null, scale: null, paneIndex: 0, label: "가격", format: (v) => `${Math.round(v).toLocaleString("ko-KR")}` });
const VOLUME_OVERLAY = makeTarget({ key: "volume", indicator: "volume", scale: "volume", paneIndex: 0, label: "거래량", format: (v) => `${Math.round(v)}` });
const RSI = makeTarget({ key: "rsi", indicator: "rsi", scale: "bound_0_100", paneIndex: 1, label: "RSI 14", format: (v) => v.toFixed(1) });
const MACD = makeTarget({ key: "macd", indicator: "macd", scale: "oscillator_zero", paneIndex: 2, label: "MACD 12 26 9", format: (v) => v.toFixed(3) });

describe("groupObjectTreeDrawings", () => {
  test("가격·거래량 겹치기·하단 패널·없는 패널 순서로 그룹을 만들고 각 대상 포매터를 쓴다", () => {
    const drawings = [
      makeDrawing("d-missing", 55.1234, { indicator: "stochSlow", scale: "bound_0_100", indicatorId: "stoch" }),
      makeDrawing("d-macd", 1.2345, { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd" }),
      makeDrawing("d-rsi", 70, { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" }),
      makeDrawing("d-vol", 12345, { indicator: "volume", scale: "volume", indicatorId: "volume" }),
      makeDrawing("d-price", 72000),
    ];

    const groups = groupObjectTreeDrawings(drawings, [PRICE, VOLUME_OVERLAY, RSI, MACD], false);

    expect(groups.map((g) => g.title)).toEqual(["가격", "거래량", "RSI 14", "MACD 12 26 9", "이 칸에 없는 패널"]);
    expect(groups[0]!.sections[0]!.items[0]!.valueText).toBe("72,000");
    expect(groups[1]!.sections[0]!.items[0]!.valueText).toBe("12345");
    expect(groups[2]!.sections[0]!.items[0]!.valueText).toBe("70.0");
    expect(groups[3]!.sections[0]!.items[0]!.valueText).toBe("1.234");
    expect(groups[4]!.missing).toBe(true);
    expect(groups[4]!.sections[0]!.items[0]!.valueText).toBe("55.12");
  });

  test("합쳐진 패널은 지표 이름을 +로 잇고 안에 지표별 소제목을 둔다", () => {
    const mergedMacd = { ...MACD, paneIndex: 1 };
    const drawings = [
      makeDrawing("d-rsi", 70, { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" }),
      makeDrawing("d-macd", 0.5, { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd" }),
    ];

    const groups = groupObjectTreeDrawings(drawings, [PRICE, RSI, mergedMacd], false);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.title).toBe("RSI 14 + MACD 12 26 9");
    expect(groups[0]!.sections.map((s) => s.title)).toEqual(["RSI 14", "MACD 12 26 9"]);
  });

  test("숨긴 지표와 접힌 패널 드로잉은 해당 패널 그룹에 남고 상태 문구를 붙인다", () => {
    const hiddenRsi: DrawingTarget = { ...RSI, state: "hidden" };
    const collapsedMacd: DrawingTarget = { ...MACD, state: "collapsed" };
    const drawings = [
      makeDrawing("d-rsi", 65, { indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi" }),
      makeDrawing("d-macd", -2.5, { indicator: "macd", scale: "oscillator_zero", indicatorId: "macd" }),
    ];

    const groups = groupObjectTreeDrawings(drawings, [PRICE, hiddenRsi, collapsedMacd], false);

    expect(groups.map((g) => g.title)).toEqual(["RSI 14", "MACD 12 26 9"]);
    expect(groups[0]!.sections[0]!.items[0]!.statusLabel).toBe("지표 숨김");
    expect(groups[1]!.sections[0]!.items[0]!.statusLabel).toBe("패널 접힘");
  });
});
