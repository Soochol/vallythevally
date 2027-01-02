// @vitest-environment happy-dom
import type { ISeriesPrimitive, Time } from "lightweight-charts";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { ReplayFill } from "../journal/replayFills";
import { applyTheme, parseTheme } from "../persist/theme";
import type { ChartHost } from "./extensions";
import { FillMarkSource, FillMarks } from "./fillMarks";

const DAY_START = 1_795_000_000;
const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const KST_OFFSET = 9 * 3600;
const fill = (side: "buy" | "sell", quantity: number, secondOfDay: number): ReplayFill => ({ side, quantity, price: 100, secondOfDay });

type Primitive = ISeriesPrimitive<Time>;

function fakeSeries() {
  const state = { primitive: null as Primitive | null, requestUpdate: vi.fn(), detached: 0 };
  const series = {
    attachPrimitive: (primitive: Primitive) => {
      state.primitive = primitive;
      primitive.attached?.({ requestUpdate: state.requestUpdate } as never);
    },
    detachPrimitive: () => {
      state.detached += 1;
      state.primitive = null;
    },
    priceToCoordinate: (price: number) => 1_000 - price,
  };
  return { series, state };
}

function makeHost(bars: Bar[], spacing: number, period: Period = "1m") {
  const el = document.createElement("div");
  document.body.append(el);
  const first = fakeSeries();
  const current = { series: first.series };
  const host = {
    el,
    chart: {
      timeScale: () => ({
        timeToCoordinate: (time: number) => {
          const index = bars.findIndex((entry) => entry.t + KST_OFFSET === time);
          return index < 0 ? null : 20 + index * spacing;
        },
      }),
    },
    series: () => current.series,
    bars: () => bars,
    view: () => ({ period }),
    marksMoved: vi.fn(),
  } as unknown as ChartHost;
  return { host, el, first, current };
}

function draw(primitive: Primitive) {
  primitive.updateAllViews?.();
  const arrows: { x: number; apex: number; base: number; color: string }[] = [];
  const texts: { text: string; x: number; y: number; baseline: string; color: string }[] = [];
  let path: { x: number; y: number }[] = [];
  const context = {
    font: "",
    fillStyle: "",
    textAlign: "",
    textBaseline: "",
    save: () => {},
    restore: () => {},
    measureText: (text: string) => ({ width: text.length * 6 }),
    beginPath: () => {
      path = [];
    },
    moveTo: (x: number, y: number) => path.push({ x, y }),
    lineTo: (x: number, y: number) => path.push({ x, y }),
    closePath: () => {},
    fill: () => arrows.push({ x: path[0]!.x, apex: path[0]!.y, base: path[1]!.y, color: context.fillStyle }),
    strokeText: () => undefined,
    fillText: (text: string, x: number, y: number) => texts.push({ text, x, y, baseline: context.textBaseline, color: context.fillStyle }),
  };
  const target = { useMediaCoordinateSpace: (run: (scope: unknown) => void) => run({ context, mediaSize: { width: 600, height: 400 } }) };
  for (const view of primitive.paneViews?.() ?? []) view.renderer()?.draw(target as never);
  return { arrows, texts };
}

const bars = (count: number): Bar[] => Array.from({ length: count }, (_, i) => ({ t: DAY_START + sec(9, i), o: 100, h: 130 + i, l: 70 - i, c: 110, v: 1 }));

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
});

describe("체결 표시 확장", () => {
  test("매수는 봉의 저가 아래, 매도는 고가 위에 화살표와 수량 글자를 그린다", () => {
    const { host, first } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1, 5)), fill("buy", 2, sec(9, 1, 40)), fill("sell", 3, sec(9, 1, 50))] });
    new FillMarks(host, source);

    const { arrows, texts } = draw(first.state.primitive!);
    const buyArrow = arrows.find((arrow) => arrow.apex < arrow.base)!;
    const sellArrow = arrows.find((arrow) => arrow.apex > arrow.base)!;
    expect(arrows).toHaveLength(2);
    expect(buyArrow.apex).toBeGreaterThan(1_000 - 69);
    expect(buyArrow.base).toBeGreaterThan(buyArrow.apex);
    expect(sellArrow.apex).toBeLessThan(1_000 - 131);
    expect(sellArrow.base).toBeLessThan(sellArrow.apex);
    expect(texts.map((text) => [text.text, text.baseline])).toEqual([["매수 7", "top"], ["매도 3", "bottom"]]);
    const buyText = texts.find((text) => text.text === "매수 7")!;
    const sellText = texts.find((text) => text.text === "매도 3")!;
    expect(buyText.y).toBeGreaterThan(buyArrow.base);
    expect(sellText.y).toBeLessThan(sellArrow.base);
    expect(buyText.x).toBe(80);
  });

  test("봉이 좁아 글자가 이웃과 겹치면 화살표만 남긴다", () => {
    const { host, first } = makeHost(bars(4), 8);
    const source = new FillMarkSource();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1)), fill("buy", 1, sec(9, 2))] });
    new FillMarks(host, source);
    const { arrows, texts } = draw(first.state.primitive!);
    expect(arrows).toHaveLength(2);
    expect(texts).toEqual([]);
  });

  test("그린 세모와 보이는 수량 글자의 자리를 상자로 내놓는다", () => {
    const { host } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    const marks = new FillMarks(host, source);
    expect(marks.markBoxes()).toEqual([]);
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1)), fill("sell", 3, sec(9, 1))] });
    expect(host.marksMoved).toHaveBeenCalledTimes(2);
    const boxes = marks.markBoxes();
    expect(boxes).toHaveLength(4);
    expect(boxes[0]).toEqual({ left: 76, right: 84, top: 935, bottom: 941 });
    expect(boxes[2]).toEqual({ left: 76, right: 84, top: 859, bottom: 865 });
  });

  test("체결이 든 봉이 없으면 그리지 않고 일봉 이상이면 그리지 않는다", () => {
    const empty = makeHost(bars(3), 60);
    const emptySource = new FillMarkSource();
    emptySource.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(11, 0))] });
    new FillMarks(empty.host, emptySource);
    expect(draw(empty.first.state.primitive!).arrows).toEqual([]);
    expect(empty.el.dataset.fillMarks).toBeUndefined();

    const daily = makeHost(bars(3), 60, "D");
    const dailySource = new FillMarkSource();
    dailySource.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1))] });
    new FillMarks(daily.host, dailySource);
    expect(draw(daily.first.state.primitive!).arrows).toEqual([]);
  });

  test("그린 표시의 목록을 data-fill-marks로 내보내고 체결이 바뀌면 다시 쓴다", () => {
    const { host, el } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    new FillMarks(host, source);
    expect(el.dataset.fillMarks).toBeUndefined();

    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1)), fill("sell", 2, sec(9, 2, 30))] });
    expect(JSON.parse(el.dataset.fillMarks!)).toEqual([
      { t: DAY_START + sec(9, 1), side: "buy", quantity: 5 },
      { t: DAY_START + sec(9, 2), side: "sell", quantity: 2 },
    ]);

    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1))] });
    expect(JSON.parse(el.dataset.fillMarks!)).toHaveLength(1);
    source.set(null);
    expect(el.dataset.fillMarks).toBeUndefined();
  });

  test("체결이 바뀌면 다시 그리도록 요청한다", () => {
    const { host, first } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    new FillMarks(host, source);
    first.state.requestUpdate.mockClear();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1))] });
    expect(first.state.requestUpdate).toHaveBeenCalledTimes(1);
  });

  test("시리즈를 바꾸면 reattach로 새 시리즈에 붙고 해제하면 떼고 표시를 지운다", () => {
    const { host, el, first, current } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1))] });
    const extension = new FillMarks(host, source);

    const second = fakeSeries();
    current.series = second.series;
    extension.reattach();
    expect(second.state.primitive).not.toBeNull();
    expect(draw(second.state.primitive!).arrows).toHaveLength(1);

    extension.dispose();
    expect(second.state.detached).toBe(1);
    expect(first.state.detached).toBe(0);
    expect(el.dataset.fillMarks).toBeUndefined();
  });

  test("한투 계좌의 체결이면 가격 칸 왼쪽 아래에 주문 시각 기준임을 적고 키움 계좌면 적지 않는다", () => {
    const { host, first } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    const fills = [fill("buy", 5, sec(9, 1))];
    source.set({ dayStartUnix: DAY_START, fills, note: "주문 시각 기준" });
    new FillMarks(host, source);
    expect(draw(first.state.primitive!).texts.map((text) => [text.text, text.x, text.y])).toContainEqual(["체결 표시는 주문 시각 기준", 8, 392]);

    source.set({ dayStartUnix: DAY_START, fills, note: null });
    expect(draw(first.state.primitive!).texts.map((text) => text.text)).toEqual(["매수 5"]);
  });

  test("해제한 뒤에는 체결이나 테마가 바뀌어도 다시 그리지 않는다", () => {
    const { host, el, first } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    const extension = new FillMarks(host, source);
    extension.dispose();
    first.state.requestUpdate.mockClear();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1))] });
    applyTheme(parseTheme("light"));
    expect(first.state.requestUpdate).not.toHaveBeenCalled();
    expect(el.dataset.fillMarks).toBeUndefined();
  });

  test("테마가 바뀌면 --up·--down 색으로 다시 칠한다", () => {
    const { host, first, el: root } = makeHost(bars(3), 60);
    const source = new FillMarkSource();
    source.set({ dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 1)), fill("sell", 5, sec(9, 2))] });
    new FillMarks(host, source);

    root.style.setProperty("--up", "rgb(1, 2, 3)");
    root.style.setProperty("--down", "rgb(4, 5, 6)");
    applyTheme(parseTheme("dark"));
    const dark = draw(first.state.primitive!);
    expect(dark.texts.map((text) => text.color)).toEqual(["rgb(1, 2, 3)", "rgb(4, 5, 6)"]);

    root.style.setProperty("--up", "rgb(7, 8, 9)");
    applyTheme(parseTheme("light"));
    const light = draw(first.state.primitive!);
    expect(light.texts[0]!.color).toBe("rgb(7, 8, 9)");
  });
});
