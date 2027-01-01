import type { IChartApi } from "lightweight-charts";
import { beforeAll, describe, expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { HexColor } from "../../lib/colors";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import init, * as wasm from "../../wasm/indicators/indicators.js";
import indicatorsWasm from "../../wasm/indicators/indicators_bg.wasm?url&inline";
import type { History } from "../barFeed";
import type { IndicatorConfig, Panel } from "../settings";
import type { ThemeTokens } from "../theme";
import type { PortListener } from "./client";
import { Engines } from "./engines";
import { IndicatorLayer } from "./layer";
import type { FromWorker } from "./protocol";
import { wasmAdapter } from "./wasm";

interface Datum {
  time: number;
  value?: number;
  color?: string;
}

class FakeSeries {
  data: Datum[] = [];
  readonly options: object[] = [];
  readonly scaleOptions: object[] = [];
  private order = -1;

  constructor(readonly pane: number) {}

  setData(data: Datum[]): void {
    this.data = [...data];
  }
  update(d: Datum): void {
    if (this.data.at(-1)?.time === d.time) this.data[this.data.length - 1] = d;
    else this.data.push(d);
  }
  applyOptions(options: object): void {
    this.options.push(options);
  }
  priceScale() {
    return { applyOptions: (options: object) => this.scaleOptions.push(options) };
  }
  createPriceLine() {
    return { applyOptions() {} };
  }
  removePriceLine() {}
  attachPrimitive() {}
  detachPrimitive() {}
  seriesOrder(): number {
    return this.order;
  }
  setSeriesOrder(order: number) {
    this.order = order;
  }
  dataByIndex(index: number): Datum | null {
    return this.data[index] ?? null;
  }
  priceFormatter(): { format(value: number): string } {
    const formatted = this.options.map((option) => (option as { priceFormat?: { formatter?: (value: number) => string } }).priceFormat?.formatter).findLast((format) => format !== undefined);
    return { format: formatted ?? String };
  }
}

const TOKENS = {
  chartBg: "#15181C",
  text2: "text2",
  fontSize: 11,
  fontFamily: "sans",
  candleUp: "#F84B54",
  candleDown: "#3689F7",
  candleUpVolDim: "#362528",
  candleDownVolDim: "#222D3C",
  ind: { "ind-1": "#FEC1A6" },
} as unknown as ThemeTokens;

const T0 = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
const at = (minute: number): UnixSeconds => T0 + minute * 60;
const close = (minute: number) => 100 + minute;
const bar = (minute: number, c = close(minute)): Bar => ({ t: at(minute), o: 100, h: 110, l: 90, c, v: 1000 });
const history = (bars: Bar[], current: Bar | null = null): History => ({ bars, current, nextBefore: null });
const VOLUME: IndicatorConfig = { id: "volume", spec: { kind: "volume", maPeriod: null }, panel: "t", visible: true, style: { colors: ["ind-1"], width: 1 } };

beforeAll(async () => {
  await init({ module_or_path: Uint8Array.from(atob(indicatorsWasm.slice(indicatorsWasm.indexOf(",") + 1)), (character) => character.charCodeAt(0)) });
});

function open(period: "1m" | "D", isIndex: boolean, configs: IndicatorConfig[], panels: Panel[]) {
  const series: FakeSeries[] = [];
  const add = (_definition: unknown, options: object, pane = 0) => {
    const added = new FakeSeries(pane);
    added.applyOptions(options);
    series.push(added);
    return added;
  };
  const chart = { addSeries: add, addCustomSeries: add, removeSeries: (removed: FakeSeries) => series.splice(series.indexOf(removed), 1), panes: () => [] };
  const engines = new Engines(wasmAdapter(wasm));
  const replies: Exclude<FromWorker, { type: "fatal" }>[] = [];
  const port: { listener?: PortListener } = {};
  const layer = new IndicatorLayer(
    { chart: chart as unknown as IChartApi, tokens: () => TOKENS, isIndex: () => isIndex, period: () => period, requestFrame: () => {}, axisFormatted: () => {}, axisCoordinates: () => [], axisFailed: () => {}, guard: (draw) => draw() },
    (listener) => {
      port.listener = listener;
      return {
        chart: 1,
        post: (message) => {
          const reply = engines.handle(message);
          if (reply && reply.type !== "fatal") replies.push(reply);
        },
        close: () => {},
      };
    },
  );
  layer.setConfigs(configs, panels);
  const answer = () => {
    for (const reply of replies.splice(0)) port.listener!.message(reply);
    layer.flush();
  };
  return { layer, series, answer };
}

describe("거래대금 지표", () => {
  const TRADED: IndicatorConfig = { id: "traded", spec: { kind: "tradedValue", maPeriod: 2 }, panel: "t", visible: true, style: { colors: ["ind-1"], width: 1 } };
  const TRADED_PANELS: Panel[] = [{ id: "t", stretch: 0.25 }];
  const NOTICE = "지수 분봉에는 거래대금이 없습니다";


  function drawn(period: "1m" | "D", isIndex: boolean, bars: Bar[], configs: IndicatorConfig[] = [TRADED]) {
    const f = open(period, isIndex, configs, TRADED_PANELS.filter((panel) => configs.some((config) => config.panel === panel.id)));
    f.layer.reset(history(bars));
    f.answer();
    const values = (series: number) => f.series[series]!.data.filter((row) => row.value !== undefined).map((row) => row.value);
    const legend = (t: UnixSeconds) => f.layer.rows(t)[0]!.values.map((value) => value.text);
    return { ...f, values, legend };
  }

  const carrying = (minute: number, a?: number): Bar => ({ ...bar(minute), v: 1000, ...(a === undefined ? {} : { a }) });

  test("가격 아래 겹치지 않은 거래대금 막대는 봉 색을 따르고 평균선과 함께 별도 패널에 그린다", () => {
    const f = drawn("D", false, [{ ...carrying(0), c: 110 }, { ...carrying(1), c: 90 }]);
    expect(f.series.map((series) => series.pane)).toEqual([1, 1]);
    expect(f.series[0]!.data.map((row) => row.color)).toEqual(["rgba(248, 75, 84, 0.38)", "rgba(54, 137, 247, 0.38)"]);
  });

  test("거래대금 증감으로 나누면 직전 봉보다 준 봉만 줄어든 색이고, 한 색으로 바꾸거나 되돌리면 다시 칠한다", () => {
    const sign = { up: "#00FF00" as HexColor, down: "#FF00FF" as HexColor, basis: "change" } as const;
    const f = drawn("D", false, [carrying(0, 200), carrying(1, 100), carrying(2, 300)], [{ ...TRADED, style: { ...TRADED.style, sign } }]);
    const colors = () => f.series[0]!.data.map((row) => row.color);
    const [more, less] = ["rgba(0, 255, 0, 0.38)", "rgba(255, 0, 255, 0.38)"];
    expect(colors()).toEqual([more, less, more]);
    f.layer.setConfigs([{ ...TRADED, style: { ...TRADED.style, sign: { up: "#00FF00" as HexColor, basis: "single" } } }], TRADED_PANELS);
    f.layer.flush();
    expect(colors()).toEqual([more, more, more]);
    f.layer.setConfigs([TRADED], TRADED_PANELS);
    f.layer.flush();
    expect(new Set(colors())).toEqual(new Set(["rgba(248, 75, 84, 0.38)"]));
  });

  test("주식 일봉은 실린 거래대금을 그리고 범례와 축은 억으로 읽는다", () => {
    const f = drawn("D", false, [carrying(0, 46_600_000_000), carrying(1, 1_300_000_000_000)]);
    expect(f.values(0)).toEqual([46_600_000_000, 1_300_000_000_000]);
    expect(f.values(1)).toEqual([673_300_000_000]);
    expect(f.legend(at(0))[0]).toBe("466억");
    expect(f.legend(at(1))).toEqual(["1.3조", "6,733억"]);
    expect(f.series[0]!.priceFormatter().format(46_600_000_000)).toBe("466억");
  });

  test("거래대금이 실리지 않은 주식 봉은 (고가+저가+종가)÷3 × 거래량으로 그린다", () => {
    const f = drawn("1m", false, [carrying(0), carrying(1)]);
    expect(f.values(0)).toEqual([((110 + 90 + close(0)) / 3) * 1000, ((110 + 90 + close(1)) / 3) * 1000]);
  });

  test("지수 일봉은 실린 거래대금만 그리고 어림하지 않는다", () => {
    const f = drawn("D", true, [carrying(0, 9_000_000_000_000), carrying(1), carrying(2, 8_000_000_000_000)]);
    expect(f.values(0)).toEqual([9_000_000_000_000, 8_000_000_000_000]);
    expect(f.layer.rows(at(2))[0]!.notice).toBeUndefined();
  });

  test.each(["t", "price"])("지수 분봉은 막대와 평균 없이 안내만 남긴다 (%s 패널)", (panel) => {
    const f = drawn("1m", true, [carrying(0), carrying(1)], [{ ...TRADED, panel }]);
    expect([f.values(0), f.values(1)]).toEqual([[], []]);
    expect(f.legend(at(1))).toEqual([]);
    expect(f.layer.rows(at(1))[0]!.notice).toBe(NOTICE);
    expect(f.layer.priceLegendValues()).toEqual(panel === "price" ? [{ id: TRADED.id, slots: [] }] : []);
  });

  test("체결이 오면 마지막 막대와 범례 값이 함께 바뀐다", () => {
    const bars = [carrying(0), carrying(1)];
    const f = drawn("1m", false, bars);
    const current = { ...bar(2, 200), h: 210, l: 190, v: 5_000_000 };
    f.layer.advance(history(bars, current), current, "live");
    f.answer();
    expect(f.values(0).at(-1)).toBe(1_000_000_000);
    expect(f.legend(current.t)[0]).toBe("10.0억");
    const more = { ...current, v: 6_000_000 };
    f.layer.advance(history(bars, more), more, "live");
    f.answer();
    expect(f.values(0).at(-1)).toBe(1_200_000_000);
    expect(f.legend(more.t)[0]).toBe("12.0억");
  });

  test("거래량과 함께 가격 패널에 겹치면 눈금을 따로 쓰고 둘 다 아래쪽에 남는다", () => {
    const overlaid: IndicatorConfig[] = [{ ...VOLUME, panel: "price" }, { ...TRADED, panel: "price", spec: { kind: "tradedValue", maPeriod: null } }];
    const f = drawn("1m", false, [carrying(0)], overlaid);
    const scaleIds = f.series.map((series) => (series.options[0] as { priceScaleId?: string }).priceScaleId);
    expect(scaleIds).toEqual(["volume:volume", "tradedValue:traded"]);
    expect(f.values(0)).toEqual([1000]);
    expect(f.values(1)).toEqual([close(0) * 1000]);
    for (const series of f.series) expect(series.scaleOptions).toContainEqual({ mode: 0, scaleMargins: { top: 0.8, bottom: 0 } });
  });
});
