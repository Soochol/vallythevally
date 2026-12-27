import type { IChartApi, IPrimitivePaneRenderer, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { expect, test } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { toChartTime } from "../../lib/time";
import type { IndicatorConfig } from "../settings";
import { mixOpaqueHex, SERIES_DIM_MIX, type ThemeTokens, withAlpha } from "../theme";
import type { CustomDefinition } from "./custom";
import { CustomExtras } from "./customExtras";
import type { OutputId, Point } from "./protocol";

const T0 = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
const at = (minute: number): UnixSeconds => T0 + minute * 60;
const bar = (minute: number): Bar => ({ t: at(minute), o: 100, h: 110, l: 90, c: 100, v: 1000 });
const BARS = Array.from({ length: 20 }, (_, i) => bar(i));
const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };
const TOKENS = { chartBg: "#15181C", text2: "#B0B6BF", fontSize: 10, fontFamily: "sans", ind: { "ind-1": "#111111", "ind-2": "#222222", "ind-3": "#333333", "ind-4": "#444444", "ind-6": "#666666", "ind-7": "#777777" } } as unknown as ThemeTokens;

const truth = (values: readonly (readonly [number, number])[]): Point[] => values.map(([minute, v]) => ({ t: at(minute), v }));
const numbers = (values: readonly (readonly [number, number, boolean?])[]): Point[] => values.map(([minute, v, up]) => ({ t: at(minute), v, ...(up === undefined ? {} : { up }) }));

interface Rect { readonly from: number; readonly to: number; readonly color: string }
interface Text { readonly text: string; readonly x: number; readonly y: number; readonly color: string }

function fixture(definition: Partial<Pick<CustomDefinition, "paints" | "numbers" | "marks">>, outputs: Partial<Record<OutputId, Point[]>>, bars: Bar[] = BARS, spacing = 40) {
  const view = { offset: 0, width: 800 };
  const points = new Map(Object.entries(outputs) as [OutputId, Point[]][]);
  const painted: ReadonlyMap<UnixSeconds, string>[] = [];
  const attached: ISeriesPrimitive<Time>[] = [];
  let lookups = 0;
  const timeScale = {
    timeToCoordinate: (time: number) => {
      lookups += 1;
      return ((time - toChartTime(at(0))) / 60) * spacing - view.offset;
    },
    options: () => ({ barSpacing: spacing }),
  };
  const main = {
    attachPrimitive: (primitive: ISeriesPrimitive<Time>) => {
      attached.push(primitive);
      primitive.attached?.({ chart: { timeScale: () => timeScale, panes: () => [{ getHeight: () => 400 }] }, series: { priceToCoordinate: (price: number) => 200 - price }, requestUpdate: () => {} } as never);
    },
    detachPrimitive: (primitive: ISeriesPrimitive<Time>) => {
      attached.splice(attached.indexOf(primitive), 1);
      primitive.detached?.();
    },
  } as unknown as ISeriesApi<SeriesType, Time>;
  let config = {
    id: "mine",
    visible: true,
    panel: "price",
    spec: { kind: "custom", indicatorId: "d", params: {}, definition: { plots: [], fills: [], marks: [], paints: [], numbers: [], ...definition } },
    style: { colors: [], width: 1, plots: {} },
  } as unknown as IndicatorConfig;
  let configs = [config];
  const extras = new CustomExtras(
    { chart: {} as IChartApi, tokens: () => TOKENS, paintBars: (colors) => painted.push(colors), guard: (draw) => draw() },
    { configs: () => configs, bars: () => bars, points: () => points, main: () => main, place: () => ({ pane: 0, slot: "right", top: undefined, format: { type: "price", precision: 0, minMove: 1 }, faded: false }) },
  );
  const paint = () => {
    const rects: Rect[] = [];
    const texts: Text[] = [];
    const arrows: string[] = [];
    let color = "";
    const context = {
      save() {}, restore() {}, beginPath() {}, closePath() {}, strokeText() {}, moveTo() {}, lineTo() {},
      fill: () => arrows.push(color),
      fillRect: (x: number, _y: number, width: number) => rects.push({ from: x, to: x + width, color }),
      fillText: (text: string, x: number, y: number) => texts.push({ text, x, y, color }),
      measureText: (text: string) => ({ width: text.length * 6 }),
      set fillStyle(value: string) {
        color = value;
      },
    };
    const scope = { context, mediaSize: { width: view.width, height: 400 }, bitmapSize: { width: view.width, height: 400 }, horizontalPixelRatio: 1, verticalPixelRatio: 1 };
    const target = { useMediaCoordinateSpace: (draw: (s: unknown) => void) => draw(scope), useBitmapCoordinateSpace: (draw: (s: unknown) => void) => draw(scope) };
    for (const primitive of attached) for (const shown of primitive.paneViews?.() ?? []) (shown.renderer() as IPrimitivePaneRenderer).draw(target as never);
    return { rects, texts, arrows };
  };
  const restyle = (plots: NonNullable<IndicatorConfig["style"]["plots"]>) => {
    config = { ...config, style: { ...config.style, plots } };
    configs = [config];
    extras.sync();
  };
  extras.sync();
  return {
    extras,
    points,
    view,
    attached,
    paint,
    restyle,
    colors: () => painted.at(-1)!,
    remove: () => {
      configs = [];
      extras.sync();
    },
    lookups: () => lookups,
  };
}

const background = (label: string) => ({ label, kind: "background" as const, at: SPAN });
const barColor = (label: string) => ({ label, kind: "bar_color" as const, at: SPAN });
const tint = (color: string) => withAlpha(color, 0.16);

test("배경은 이어진 봉을 한 면으로 칠하고, 맞닿은 다른 배경과 틈이나 겹침이 없다", () => {
  const f = fixture({ paints: [background("구간"), background("다음")] }, {
    "background:구간": truth([[1, 1], [2, 1], [3, 1], [4, 0], [5, 1], [7, 1]]),
    "background:다음": truth([[8, 1], [9, 1]]),
  });

  expect(f.paint().rects).toEqual([
    { from: 20, to: 140, color: tint("#666666") },
    { from: 180, to: 220, color: tint("#666666") },
    { from: 260, to: 300, color: tint("#666666") },
    { from: 300, to: 380, color: tint("#777777") },
  ]);
});

test("배경은 다시보기의 미래 봉에서 흐리게 칠하고, 고른 색을 따르며, 숨기거나 지우면 남지 않는다", () => {
  const f = fixture({ paints: [background("구간")] }, { "background:구간": [{ t: at(1), v: 1 }, { t: at(2), v: 1, dim: true }] });
  expect(f.paint().rects.map((rect) => rect.color)).toEqual([tint("#666666"), tint(mixOpaqueHex("#666666", TOKENS.chartBg, SERIES_DIM_MIX))]);

  f.restyle({ 구간: { color: "ind-1" } });
  expect(f.paint().rects[0]!.color).toBe(tint("#111111"));

  f.restyle({ 구간: { view: "hidden" } });
  expect(f.paint().rects).toEqual([]);

  f.restyle({});
  f.remove();
  expect(f.paint().rects).toEqual([]);
});

test("봉 색은 조건이 맞은 시각에만 주고, 뒤에 적은 색이 이기며, 바뀐 것이 없으면 같은 값을 다시 준다", () => {
  const f = fixture({ paints: [barColor("가"), barColor("나")] }, {
    "bar_color:가": truth([[1, 1], [2, 1], [3, 0]]),
    "bar_color:나": truth([[2, 1]]),
  });
  const first = f.colors();
  expect([...first]).toEqual([[at(1), "#222222"], [at(2), "#444444"]]);

  f.extras.sync();
  expect(f.colors()).toBe(first);

  f.points.get("bar_color:가")!.push({ t: at(4), v: 1 });
  f.extras.sync();
  expect([...f.colors().keys()]).toEqual([at(1), at(2), at(4)]);

  f.restyle({ 가: { color: "ind-1" }, 나: { view: "hidden" } });
  expect([...f.colors().values()]).toEqual(["#111111", "#111111", "#111111"]);

  f.remove();
  expect(f.colors().size).toBe(0);
});

test("숫자는 조건이 맞은 봉의 위나 아래에 앱 서식으로 적고, 조건이 빈 봉에는 적지 않는다", () => {
  const f = fixture({ numbers: [{ label: "위", side: "above", at: SPAN }, { label: "아래", side: "below", at: SPAN }] }, {
    "number:위": numbers([[1, 70_100, true], [3, 12_345_000, true], [5, 7, false], [7, 9]]),
    "number:아래": numbers([[9, -12.5, true]]),
  });

  const { texts, arrows } = f.paint();
  expect(texts.map((text) => [text.text, text.x])).toEqual([["70,100", 40], ["1,235만", 120], ["−12.50", 360]]);
  expect([texts[0]!.y < 200 - 110, texts[2]!.y > 200 - 90, texts[0]!.color]).toEqual([true, true, TOKENS.text2]);
  expect(arrows).toEqual([]);

  f.restyle({ 위: { color: "ind-1" }, 아래: { view: "hidden" } });
  expect(f.paint().texts.map((text) => text.color)).toEqual(["#111111", "#111111"]);
});

test("겹치는 숫자는 줄여서 적고, 같은 봉의 표시와는 층을 나눈다", () => {
  const crowded = fixture({ numbers: [{ label: "값", side: "above", at: SPAN }] }, { "number:값": numbers([[1, 100_000, true], [2, 100_000, true], [6, 5, true]]) }, BARS, 20);
  expect(crowded.paint().texts.map((text) => text.text)).toEqual(["100,000", "5"]);

  const stacked = fixture({ marks: [{ label: "돌파", side: "above", at: SPAN }], numbers: [{ label: "값", side: "above", at: SPAN }] }, {
    "mark:돌파": truth([[1, 1]]),
    "number:값": numbers([[1, 5, true]]),
  });
  const { texts } = stacked.paint();
  expect(texts.map((text) => text.text)).toEqual(["돌파", "5"]);
  expect(texts[1]!.y).toBeLessThan(texts[0]!.y - 10);
});

test("모든 봉에 숫자를 적어도 겹치지 않게 남고, 옮겨도 같은 봉의 숫자가 남는다", () => {
  const bars = Array.from({ length: 2_000 }, (_, i) => bar(i));
  const f = fixture({ numbers: [{ label: "값", side: "above", at: SPAN }] }, { "number:값": numbers(bars.map((_, i): [number, number, boolean] => [i, 10_000 + i, true])) }, bars, 7);
  const shownFrom = (offset: number) => {
    f.view.offset = offset;
    return f.paint().texts.map((text) => ({ text: text.text, x: text.x }));
  };
  const first = shownFrom(3_000);
  expect(first.length).toBeGreaterThan(10);
  for (let i = 1; i < first.length; i++) expect(first[i]!.x - first[i - 1]!.x).toBeGreaterThan(36);
  const moved = new Set(shownFrom(3_207).map(({ text }) => text));
  expect(first.filter(({ x }) => x >= 207).every(({ text }) => moved.has(text))).toBe(true);
});

test("5,000봉에서 세 가지를 모두 써도 보이는 범위만 찾아 그린다", () => {
  const bars = Array.from({ length: 5_000 }, (_, i) => bar(i));
  const every = bars.map((_, i): [number, number] => [i, i % 2]);
  const f = fixture({ paints: [background("구간"), barColor("급증")], numbers: [{ label: "값", side: "above", at: SPAN }] }, {
    "background:구간": truth(every),
    "bar_color:급증": truth(every),
    "number:값": numbers(every.map(([minute]): [number, number, boolean] => [minute, minute, true])),
  }, bars);
  f.view.offset = 4_000 * 40;
  const before = f.lookups();

  const { rects, texts } = f.paint();

  expect([rects.length, texts.length]).toEqual([10, 21]);
  expect(f.lookups() - before).toBeLessThan(200);
});

const overlapping = (texts: readonly Text[]) => texts.flatMap((a, i) => texts.slice(i + 1)
  .filter((b) => Math.abs(a.x - b.x) < ((a.text.length + b.text.length) * 6) / 2 && Math.abs(a.y - b.y) < 10)
  .map((b) => `${a.text} x ${b.text}`));

test("숫자는 같은 줄이 아닌 숫자와 두 봉 옆의 표시 이름과도 겹치지 않는다", () => {
  const falling = Array.from({ length: 20 }, (_, i): Bar => ({ ...bar(i), h: 200 - i * 10, l: 0 }));
  const stacked = fixture({ numbers: [{ label: "가", side: "above", at: SPAN }, { label: "나", side: "above", at: SPAN }] }, {
    "number:가": numbers([[1, 70_100, true], [3, 69_900, true]]),
    "number:나": numbers([[3, 71_200, true]]),
  }, falling, 7).paint().texts;
  expect(overlapping(stacked)).toEqual([]);
  expect(stacked.length).toBeGreaterThan(0);

  const beside = fixture({ marks: [{ label: "돌파", side: "above", at: SPAN }], numbers: [{ label: "값", side: "above", at: SPAN }] }, {
    "number:값": numbers([[1, 70_100, true], [2, 70_200, true]]),
    "mark:돌파": truth([[3, 1]]),
  }, BARS, 7).paint().texts;
  expect(overlapping(beside)).toEqual([]);
  expect(beside.map(({ text }) => text)).toContain("돌파");
});
