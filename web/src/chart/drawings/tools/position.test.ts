import { describe, expect, test } from "vitest";
import type { ToolContext } from "../toolSpec";
import type { DrawingPoint } from "../types";
import { long, positionDefaults, riskReward, short } from "./position";

const ctx: ToolContext = {
  toScreen: (p) => (p.t < 0 ? null : { x: p.t / 10, y: 500 - p.price }),
  fromScreen: (s) => ({ t: s.x * 10, price: 500 - s.y }),
  xOf: (t) => (t < 0 ? null : t / 10),
  yOf: (price) => 500 - price,
  timeAt: (x) => x * 10,
  priceAt: (y) => 500 - y,
  shiftBars: (t, n) => t + n * 60,
  barsBetween: () => null,
  barsIn: () => [],
  period: "D",
  fineBarsIn: () => ({ kind: "loading" }),
  paneWidth: 800,
  paneHeight: 500,
  formatPrice: (p) => `${p}`,
  formatTime: (t) => `t${t}`,
  logScale: false,
};
const style = positionDefaults();
const place = (tool: typeof long, at: DrawingPoint) => {
  if (tool.placement.kind !== "points" || tool.placement.oneClick === undefined) throw new Error("not one-click");
  return tool.placement.oneClick(at, ctx);
};
const handleMove = (tool: typeof long, points: DrawingPoint[], index: number, to: DrawingPoint, c: ToolContext = ctx) => {
  const handle = tool.handles({ points, style, text: null, selected: true }, c)[index];
  if (handle === undefined) throw new Error(`no handle ${index}`);
  return handle.move(points, to, c);
};
const labelSpots = (tool: typeof long, points: DrawingPoint[], c: ToolContext = ctx) =>
  tool.shapes({ points, style, text: null, selected: false }, c).flatMap((s) => (s.kind === "text" ? [[s.at.x, s.align]] : []));
const texts = (tool: typeof long, points: DrawingPoint[]) =>
  tool.shapes({ points, style, text: null, selected: false }, ctx).flatMap((s) => (s.kind === "text" ? [s.text] : []));

describe("매수 포지션", () => {
  const entry = { t: 1000, price: 200 };
  const points = place(long, entry);

  test("한 번 누르면 진입, +10% 목표와 20봉 뒤 오른쪽 끝, −5% 손절의 세 점이 된다", () => {
    expect(long.placement).toMatchObject({ kind: "points", count: 3 });
    expect(points).toEqual([entry, { t: 1000 + 20 * 60, price: 220 }, { t: 1000, price: 190 }]);
  });

  test("목표 띠는 $up, 손절 띠는 $down이고, 변화율과 손익비를 늘 적는다", () => {
    const shapes = long.shapes({ points, style, text: null, selected: false }, ctx);
    expect(shapes.filter((s) => s.kind === "rect").map((s) => s.kind === "rect" && s.fill?.color)).toEqual(["$up", "$down"]);
    expect(texts(long, [entry, { t: 2200, price: 230 }, { t: 1000, price: 185 }])).toEqual(["목표 230  +15.00%", "손절 185  −7.50%", "진입 200  손익비 2.00"]);
  });

  test("손익비는 목표 폭 ÷ 손절 폭이고, 손절 폭이 0이면 적지 않는다", () => {
    expect(riskReward(100, 130, 90)).toBe(3);
    expect(riskReward(100, 70, 110)).toBe(3);
    expect(riskReward(100, 130, 100)).toBeNull();
    expect(texts(long, [entry, { t: 2200, price: 220 }, entry]).some((t) => t.includes("손익비"))).toBe(false);
  });

  test("핸들은 목표가, 손절가, 오른쪽 끝, 진입 점 순서다", () => {
    expect(long.handles({ points, style, text: null, selected: true }, ctx).map((h) => h.at)).toEqual([
      { x: 100, y: 500 - points[1]!.price },
      { x: 100, y: 310 },
      { x: 220, y: 300 },
      { x: 100, y: 300 },
    ]);
  });

  test("목표가는 진입가 아래로, 손절가는 진입가 위로 넘어가지 않는다", () => {
    expect(handleMove(long, points, 0, { t: 0, price: 250 })[1]).toEqual({ t: 2200, price: 250 });
    expect(handleMove(long, points, 0, { t: 0, price: 150 })[1]).toEqual({ t: 2200, price: 200 });
    expect(handleMove(long, points, 1, { t: 0, price: 180 })[2]).toEqual({ t: 1000, price: 180 });
    expect(handleMove(long, points, 1, { t: 0, price: 260 })[2]).toEqual({ t: 1000, price: 200 });
  });

  test("오른쪽 끝은 시각만, 진입 점은 손절가와 목표가 사이에서 움직인다", () => {
    expect(handleMove(long, points, 2, { t: 5000, price: 1 })).toEqual([entry, { t: 5000, price: points[1]!.price }, points[2]]);
    expect(handleMove(long, points, 3, { t: 1500, price: 400 })[0]).toEqual({ t: 1500, price: points[1]!.price });
    expect(handleMove(long, points, 3, { t: 9000, price: 1 })[0]).toEqual({ t: 2140, price: 190 });
  });

  test("오른쪽 끝과 진입 점은 상자 폭을 1봉 아래로 줄이지 못한다", () => {
    expect(handleMove(long, points, 2, { t: 0, price: 1 })[1]).toEqual({ t: 1060, price: points[1]!.price });
  });

  test("글자는 상자 오른쪽 바깥, 자리가 없으면 왼쪽 바깥, 양쪽 다 없으면 상자 안 오른쪽에 두고, 상자가 화면 밖이면 없다", () => {
    const offscreen: ToolContext = { ...ctx, toScreen: (p) => ({ x: p.t / 10, y: 500 - p.price }), xOf: (t) => t / 10 };
    const three = (from: number, to: number) => [{ t: from, price: 200 }, { t: to, price: 220 }, { t: from, price: 190 }];
    expect(labelSpots(long, points)).toEqual([[232, "left"], [232, "left"], [232, "left"]]);
    expect(labelSpots(long, three(7800, 9000))).toEqual([[768, "right"], [768, "right"], [768, "right"]]);
    expect(labelSpots(long, three(7000, 7900))).toEqual([[688, "right"], [688, "right"], [688, "right"]]);
    expect(labelSpots(short, three(-1000, 10000), offscreen)).toEqual([[788, "right"], [788, "right"], [788, "right"]]);
    expect(labelSpots(long, three(-2000, 4000), offscreen)).toEqual([[412, "left"], [412, "left"], [412, "left"]]);
    expect(labelSpots(long, three(-5000, -1000), offscreen)).toEqual([]);
    expect(labelSpots(long, three(9000, 12000), offscreen)).toEqual([]);
  });

  test("진입과 목표가 한 봉 안에 있어도 가격만 끌면 시각은 그대로다", () => {
    const day = 86_400;
    const daily: ToolContext = { ...ctx, shiftBars: (t, n) => (Math.floor(t / day) + n) * day };
    const sameBar = [{ t: 2 * day + 3_600, price: 200 }, { t: 2 * day + 7_200, price: 220 }, { t: 2 * day + 3_600, price: 190 }];
    expect(handleMove(long, sameBar, 3, { t: sameBar[0]!.t, price: 205 }, daily)[0]).toEqual({ t: sameBar[0]!.t, price: 205 });
    expect(handleMove(long, sameBar, 2, { t: sameBar[1]!.t, price: 1 }, daily)[1]).toEqual(sameBar[1]);
  });

  test("점이 모자라거나 화면에 못 놓으면 던지지 않는다", () => {
    expect(long.shapes({ points: [entry], style, text: null, selected: false }, ctx)).toEqual([]);
    expect(long.shapes({ points: [{ t: -1, price: 1 }, ...points.slice(1)], style, text: null, selected: false }, ctx)).toEqual([]);
    expect(long.shapes({ points: points.slice(0, 2), style, text: null, selected: false }, ctx).filter((s) => s.kind === "rect")).toHaveLength(1);
    expect(long.handles({ points: points.slice(0, 2), style, text: null, selected: true }, ctx)).toEqual([]);
  });
});

test("진입가가 음수여도 매수 목표는 위, 손절은 아래다", () => {
  const [entry, target, stop] = place(long, { t: 1000, price: -100 });
  expect(target!.price).toBeGreaterThan(entry!.price);
  expect(stop!.price).toBeLessThan(entry!.price);
  expect(texts(long, [entry!, target!, stop!])).toEqual(["목표 -90  +10.00%", "손절 -105  −5.00%", "진입 -100  손익비 2.00"]);
});

describe("매도 포지션", () => {
  const entry = { t: 1000, price: 200 };
  const points = place(short, entry);

  test("목표는 진입가 아래 −10%, 손절은 위 +5%다", () => {
    expect(points.map((p) => Math.round(p.price))).toEqual([200, 180, 210]);
    expect(texts(short, points)).toEqual(["목표 180  −10.00%", "손절 210  +5.00%", "진입 200  손익비 2.00"]);
  });

  test("목표가는 진입가 위로, 손절가는 진입가 아래로 넘어가지 않는다", () => {
    expect(handleMove(short, points, 0, { t: 0, price: 230 })[1]?.price).toBe(200);
    expect(handleMove(short, points, 0, { t: 0, price: 170 })[1]?.price).toBe(170);
    expect(handleMove(short, points, 1, { t: 0, price: 150 })[2]?.price).toBe(200);
    expect(handleMove(short, points, 1, { t: 0, price: 220 })[2]?.price).toBe(220);
  });

  test("좌표를 바로 넣어도 핸들과 같은 범위에서 멈춘다", () => {
    const [, target, stop] = points;
    expect(short.setPoint?.(points, 1, { t: target!.t, price: 230 }, ctx)[1]).toEqual({ t: target!.t, price: 200 });
    expect(short.setPoint?.(points, 1, { t: 0, price: 170 }, ctx)[1]).toEqual({ t: 1060, price: 170 });
    expect(short.setPoint?.(points, 2, { t: stop!.t, price: 150 }, ctx)[2]).toEqual({ t: stop!.t, price: 200 });
    expect(short.setPoint?.(points, 0, { t: 9000, price: 300 }, ctx)[0]).toEqual({ t: target!.t - 60, price: stop!.price });
  });
});

test("포지션 스타일: 글자 색 막대, 모르는 키 보존, 틀린 값은 기본값", () => {
  expect(long.bar).toMatchObject({ fill: undefined, lineColor: undefined });
  expect(long.parseStyle(long.bar.textColor?.set(style, "#ffffff"))).toMatchObject({ label: { color: "#ffffff" } });
  expect(short.parseStyle({ v: 2, extra: 1, profit: { opacity: -1 }, stop: "x" })).toMatchObject({ v: 1, extra: 1, profit: { on: true, color: "$up", opacity: 0 }, stop: style.stop });
});
