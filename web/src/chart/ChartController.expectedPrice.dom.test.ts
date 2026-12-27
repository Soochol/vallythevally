// @vitest-environment happy-dom
import type { ISeriesPrimitive, ISeriesPrimitiveAxisView, Time } from "lightweight-charts";
import { describe, expect, test, vi } from "vitest";
import type { Quote } from "../api/generated/Quote";

const recorded = vi.hoisted(() => ({
  series: [] as { rows: { time: number; close?: number; value?: number }[] }[],
  main: null as null | { rows: { time: number; close?: number }[]; tag: unknown; ticks: (values: number[]) => string[] },
  crosshair: null as null | ((param: { time?: number }) => void),
}));

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  const mocked = createMockLightweightCharts(actual);
  return {
    ...mocked,
    createChart: (...args: Parameters<typeof mocked.createChart>) => {
      const chart = mocked.createChart(...args);
      return {
        ...chart,
        subscribeCrosshairMove: (listener: (param: { time?: number }) => void) => {
          recorded.crosshair = listener;
        },
        addSeries: (def: unknown, options?: { priceFormat?: { tickmarksFormatter(values: number[]): string[] } }) => {
          const series = chart.addSeries(def);
          const rows: { time: number; close?: number; value?: number }[] = [];
          const own = { rows, tag: null as unknown, ticks: (values: number[]) => options!.priceFormat!.tickmarksFormatter(values) };
          if (def === actual.CandlestickSeries) Object.assign(series.getPane(), { getSeries: () => [series] });
          const { setData, update, attachPrimitive } = series;
          Object.assign(series, {
            options: () => ({ visible: true, priceScaleId: "right", lastValueVisible: false }),
            priceToCoordinate: (price: number) => (75_000 - price) / 20,
            setData: (data: typeof rows) => {
              rows.splice(0, rows.length, ...data);
              setData(data);
            },
            update: (row: (typeof rows)[number]) => {
              if (rows.at(-1)?.time === row.time) rows[rows.length - 1] = row;
              else rows.push(row);
              update(row);
            },
            dataByIndex: () => rows.at(-1) ?? null,
            lastValueData: () => (rows.length === 0 ? { noData: true } : { noData: false, price: rows.at(-1)!.close, color: "#000000" }),
            attachPrimitive: (primitive: ISeriesPrimitive<Time>) => {
              if (primitive.constructor.name === "LastPriceTag") {
                own.tag = primitive;
                primitive.attached?.({ series, chart: chart } as never);
              }
              attachPrimitive(primitive as never);
            },
          });
          recorded.series.push(own);
          if (def === actual.CandlestickSeries) recorded.main = own;
          return series;
        },
      };
    },
  };
});

import { ChartController } from "./ChartController";
import { createChartControllerHarness, dayBar, flush, kst, pageOf, setupChartControllerDomTest } from "./chartControllerTestHarness";
import { readThemeTokens } from "./theme";

setupChartControllerDomTest();

const quote = (price: number, change: number, symbol = "005930"): Quote => ({ symbol, price, change, changeRate: change / 700, volume: 1, t: kst("2026-11-10T08:55:00"), source: "expected", venue: "combined" });

const part = (h: { el: HTMLElement }, selector: string): HTMLElement => h.el.querySelector<HTMLElement>(selector)!;

const title = (h: { el: HTMLElement }) => {
  const row = part(h, "[data-price-row]");
  return {
    close: row.firstElementChild!.textContent,
    change: part(h, "[data-legend-change]").textContent,
    direction: ["text-up", "text-down", "text-text-2"].find((name) => row.firstElementChild!.classList.contains(name)),
    spoken: row.textContent!.includes("예상체결"),
    mark: row.querySelector('[title="예상체결가"]')?.getAttribute("aria-hidden") ?? null,
  };
};

const belowTitle = (h: { el: HTMLElement }) => part(h, "[data-ohlc-line]").parentElement!.textContent;

const TRADE_TITLE = { close: "70,000", change: "+1,000  +1.45%", direction: "text-up", spoken: false, mark: null };
const EXPECTED_TITLE = { close: "71,000*", change: "+1,000  +1.43%", direction: "text-up", spoken: true, mark: "true" };

async function expectFetchedPill(h: { el: HTMLElement }, shown: boolean) {
  const pill = [...part(h, "[data-price-row]").children].find((child) => child.textContent === "조회 값") as HTMLElement;
  expect(pill.hidden).toBe(!shown);
}

const axisView = (): ISeriesPrimitiveAxisView => {
  const tag = recorded.main!.tag as ISeriesPrimitive<Time>;
  tag.updateAllViews!();
  return tag.priceAxisViews!()[0]!;
};

const DAILY = [dayBar("2026-11-05", 68_000), dayBar("2026-11-06", 69_000), dayBar("2026-11-09", 70_000)];

async function openedChart(page = pageOf("D", DAILY)) {
  recorded.series.length = 0;
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-10T08:55:00+09:00"));
  const h = createChartControllerHarness(ChartController);
  h.controller.apply(h.view("D", {}, {
    indicators: [
      { id: "vol", spec: { kind: "volume", maPeriod: null }, panel: "volume", visible: true, style: { colors: ["ind-1"], width: 1 } },
      { id: "ma20", spec: { kind: "ma", period: 20, method: "sma" }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } },
    ],
  }));
  h.normal.shift()!.resolve(page);
  await flush();
  return h;
}

describe("ChartController 동시호가 예상체결가", () => {
  test("예상체결가를 여러 번 받아도 봉·거래량·지표 값과 봉 수는 그대로이고 현재가 태그만 *와 함께 옮긴다", async () => {
    const h = await openedChart();
    const shot = () => JSON.stringify({
      bars: h.controller.viewportSnapshot()!.bars,
      count: h.el.dataset.barCount,
      series: recorded.series.map((series) => series.rows),
      indicators: h.workerMessages,
      belowTitle: belowTitle(h),
    });
    const before = shot();
    expect(h.controller.viewportSnapshot()!.bars.map((bar) => bar.v)).toEqual([1000, 1000, 1000]);
    expect(axisView().text()).toBe("70000");

    const tokens = readThemeTokens();
    const seen: string[] = [];
    for (const [price, change] of [[71_000, 1000], [69_000, -1000], [70_000, 0]] as const) {
      h.controller.setExpectedQuote(quote(price, change));
      await flush();
      seen.push(axisView().text());
      expect(shot()).toBe(before);
    }
    expect(seen).toEqual(["71000*", "69000*", "70000*"]);
    expect(axisView().backColor()).toBe(tokens.text2);

    h.controller.setExpectedQuote(null);
    expect(axisView().text()).toBe("70000");
    expect(shot()).toBe(before);
    h.controller.dispose();
  });

  test("차트 제목의 가격과 등락은 예상체결가를 *와 함께 따라가고 사라지면 체결가로 돌아온다", async () => {
    const h = await openedChart({ ...pageOf("D", DAILY), current: DAILY.at(-1)! });
    await flush();
    expect(title(h)).toEqual(TRADE_TITLE);
    await expectFetchedPill(h, true);

    h.controller.setExpectedQuote(quote(71_000, 1000));
    await flush();
    expect(title(h)).toEqual(EXPECTED_TITLE);
    await expectFetchedPill(h, false);

    h.controller.setExpectedQuote(quote(68_300, -700));
    await flush();
    expect(title(h)).toEqual({ close: "68,300*", change: "−700  −1.00%", direction: "text-down", spoken: true, mark: "true" });

    h.controller.setExpectedQuote(null);
    await flush();
    expect(title(h)).toEqual(TRADE_TITLE);
    await expectFetchedPill(h, true);
    h.controller.dispose();
  });

  test("제목의 등락이 바뀌어도 등락 글자 요소는 그대로 두고 글자만 바꾼다", async () => {
    const h = await openedChart({ ...pageOf("D", DAILY), current: DAILY.at(-1)! });
    await flush();
    const change = part(h, "[data-legend-change]");
    const elements = [...change.children];
    expect(elements.map((element) => element.textContent)).toEqual(["+1,000  ", "+1.45%"]);

    h.controller.setExpectedQuote(quote(68_300, -700));
    await flush();
    expect([...change.children].map((element) => element.textContent)).toEqual(["−700  ", "−1.00%"]);
    expect([...change.children].every((element, index) => element === elements[index])).toBe(true);
    h.controller.dispose();
  });

  test("봉을 가리키는 동안 차트 제목은 그 봉을 보이고 벗어나면 예상체결가로 돌아온다", async () => {
    const h = await openedChart();
    h.controller.setExpectedQuote(quote(71_000, 1000));
    await flush();
    const resting = belowTitle(h);

    recorded.crosshair!({ time: recorded.main!.rows[1]!.time });
    await flush();
    expect(title(h)).toEqual({ close: "69,000", change: "+1,000  +1.47%", direction: "text-up", spoken: false, mark: null });
    expect(belowTitle(h)).not.toBe(resting);

    recorded.crosshair!({});
    await flush();
    expect(title(h)).toEqual(EXPECTED_TITLE);
    expect(belowTitle(h)).toBe(resting);
    h.controller.dispose();
  });

  test("다른 종목의 예상체결가는 태그를 옮기지 않는다", async () => {
    const h = await openedChart();
    h.controller.setExpectedQuote(quote(71_000, 1000, "000660"));
    await flush();
    expect(axisView().text()).toBe("70000");
    expect(title(h)).toEqual(TRADE_TITLE);
    h.controller.dispose();
  });

  test("저장본을 보는 동안에는 예상체결가로 태그를 옮기지 않는다", async () => {
    const h = await openedChart({ ...pageOf("D", DAILY), source: "saved", closedThrough: "2026-11-09", venueBasis: "krx" } as never);
    expect(h.el.dataset.origin).toBe("saved");
    h.controller.setExpectedQuote(quote(71_000, 1000));
    await flush();
    const ticks = () => recorded.main!.ticks([70_000, 71_000]);
    ticks();
    await flush();
    await flush();
    expect(ticks()).toEqual(["", "71,000"]);
    expect(title(h)).toEqual(TRADE_TITLE);
    h.controller.dispose();
  });

  test("과거 시점을 보는 동안에는 예상체결가를 보이지 않고 돌아오면 다시 보인다", async () => {
    const h = await openedChart();
    h.controller.setExpectedQuote(quote(71_000, 1000));
    expect(await h.controller.jumpToDate("2026-11-06")).toBe("moved");
    await flush();
    expect(axisView().text()).toBe("69000");
    expect(title(h)).toEqual({ close: "69,000", change: "+1,000  +1.47%", direction: "text-up", spoken: false, mark: null });
    h.controller.returnToLive();
    await flush();
    expect(axisView().text()).toBe("71000*");
    expect(title(h)).toEqual(EXPECTED_TITLE);
    h.controller.dispose();
  });

  test("틱 복기가 예상체결가보다 우선한다", async () => {
    const h = await openedChart();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [{ t: kst("2026-11-09T09:00:00"), o: 70_000, h: 70_100, l: 69_900, c: 70_000, v: 10 }]));
    await flush();
    h.controller.setExpectedQuote(quote(71_000, 1000));
    expect(axisView().text()).toBe("71000*");
    const frame = { cursorMs: 9 * 60 * 60_000, price: 68_500, bars1m: [], inGap: false, inSession: false, formingBar: null };
    h.controller.setTickReplay({
      session: { symbol: "005930", date: "20261106", dayStartUnix: kst("2026-11-06T00:00:00"), minutes: [], trades: [], books: [] } as never,
      engine: { getFrame: () => frame, subscribeFrame: (cb: (next: typeof frame) => void) => { cb(frame); return () => {}; } } as never,
      isArchive: false,
      futureBars: "dim",
    });
    await flush();
    expect(axisView().text()).not.toContain("*");
    expect(title(h)).toMatchObject({ spoken: false, mark: null });
    expect(title(h).close).not.toContain("*");
    h.controller.setTickReplay(null);
    h.controller.dispose();
  });
});

describe("ChartController 현재가의 등락률 기준", () => {
  const QUOTED_TITLE = { ...TRADE_TITLE, change: "+3,000  +4.48%" };
  const previousClose = { symbol: "005930", price: 67_000 };

  test("앞 봉 종가와 시세의 전일 종가가 다르면 제목은 시세를 따르고 봉 값 줄은 그대로다", async () => {
    const h = await openedChart();
    const resting = belowTitle(h);
    h.controller.setPreviousClose(previousClose);
    await flush();
    expect(title(h)).toEqual(QUOTED_TITLE);
    expect(belowTitle(h)).toBe(resting);

    h.controller.setPreviousClose(null);
    await flush();
    expect(title(h)).toEqual(TRADE_TITLE);
    h.controller.dispose();
  });

  test("가리킨 봉은 앞 봉 종가로 재고 벗어나면 시세의 전일 종가로 돌아온다", async () => {
    const h = await openedChart();
    h.controller.setPreviousClose(previousClose);
    recorded.crosshair!({ time: recorded.main!.rows[1]!.time });
    await flush();
    expect(title(h).change).toBe("+1,000  +1.47%");
    recorded.crosshair!({});
    await flush();
    expect(title(h)).toEqual(QUOTED_TITLE);
    h.controller.dispose();
  });

  test("다른 종목의 전일 종가와 과거 시점에는 앞 봉 종가로 잰다", async () => {
    const h = await openedChart();
    h.controller.setPreviousClose({ symbol: "000660", price: 67_000 });
    await flush();
    expect(title(h)).toEqual(TRADE_TITLE);

    h.controller.setPreviousClose(previousClose);
    expect(await h.controller.jumpToDate("2026-11-06")).toBe("moved");
    await flush();
    expect(title(h).change).toBe("+1,000  +1.47%");
    h.controller.returnToLive();
    await flush();
    expect(title(h)).toEqual(QUOTED_TITLE);
    h.controller.dispose();
  });

  test("칸 상태는 과거 시점의 봉인지를 함께 알린다", async () => {
    const h = await openedChart();
    expect(h.statuses.at(-1)).toMatchObject({ kind: "ready", latest: { c: 70_000 }, pastView: false });
    expect(await h.controller.jumpToDate("2026-11-06")).toBe("moved");
    expect(h.statuses.at(-1)).toMatchObject({ kind: "ready", latest: { c: 69_000 }, prev: { c: 68_000 }, pastView: true });
    h.controller.returnToLive();
    await flush();
    expect(h.statuses.at(-1)).toMatchObject({ kind: "ready", latest: { c: 70_000 }, pastView: false });
    h.controller.dispose();
  });
});
