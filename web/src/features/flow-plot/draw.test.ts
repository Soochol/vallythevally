import { expect, test } from "vitest";
import { drawFlowPlot } from "./draw";
import { flowGeometry } from "./geometry";
import { recordingCanvas } from "./recordingCanvas";
import { frameFromRows, NET_SPEC, STRENGTH_SPEC } from "./sampleFrames";
import type { FlowPalette } from "./types";

const PALETTE: FlowPalette = {
  text: "text",
  textMuted: "muted",
  lineSubtle: "subtle",
  lineStrong: "strong",
  up: "up",
  down: "down",
  upSoft: "upSoft",
  downSoft: "downSoft",
  surface: "surface",
  raised: "raised",
  labelFont: "11px x",
  tagFont: "11px x",
};

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ minute: 540 + index, main: 100 + index, aux: 100 - index, up: 10 + index, down: 5 }));

function draw(frame = frameFromRows(rows(5)), over: { count?: number; cursorIndex?: number | null; width?: number; spec?: typeof STRENGTH_SPEC } = {}) {
  const { context, calls } = recordingCanvas();
  const geometry = flowGeometry(over.width ?? 400, 120);
  drawFlowPlot(context, { frame, count: over.count ?? frame.minutes.length, spec: over.spec ?? STRENGTH_SPEC, geometry, palette: PALETTE, cursorIndex: over.cursorIndex ?? null });
  return { calls, geometry };
}

const named = (calls: ReturnType<typeof draw>["calls"], name: string) => calls.filter((call) => call.name === name);

test("처음에 화면을 지우고 막대를 매수는 up 색·매도는 down 색으로 그린다", () => {
  const { calls } = draw();
  expect(calls[0]?.name).toBe("clearRect");
  const barFills = named(calls, "fillRect").map((call) => call.fillStyle);
  expect(barFills.filter((color) => color === "up")).toHaveLength(5);
  expect(barFills.filter((color) => color === "down")).toHaveLength(5);
});

test("체결강도는 면을 칠하지 않고 순매수는 기준선 위 아래를 나눠 칠한다", () => {
  const strength = draw();
  expect(named(strength.calls, "clip")).toHaveLength(0);
  const net = draw(frameFromRows(rows(5).map((row, index) => ({ ...row, main: index - 2 }))), { spec: NET_SPEC });
  expect(named(net.calls, "clip")).toHaveLength(2);
  expect(named(net.calls, "fill").map((call) => call.fillStyle).sort()).toEqual(["downSoft", "upSoft"]);
});

test("보이는 점 밖의 값은 그리지 않는다", () => {
  const frame = frameFromRows([...rows(3), { minute: 700, main: 9999, aux: 9999, up: 1e9, down: 1e9 }]);
  const all = draw(frame);
  const cut = draw(frame, { count: 3 });
  expect(named(cut.calls, "fillRect").length).toBeLessThan(named(all.calls, "fillRect").length);
  const tickLabels = (calls: typeof cut.calls) => named(calls, "fillText").map((call) => String(call.args[0]));
  expect(tickLabels(cut.calls).join(",")).not.toContain("9999");
});

test("점이 하나뿐이면 선 대신 점을 찍는다", () => {
  const { calls } = draw(frameFromRows([{ minute: 560, main: 105, aux: 103 }]));
  expect(named(calls, "arc").length).toBeGreaterThanOrEqual(1);
  expect(named(calls, "fillText").some((call) => call.args[0] === "105.0%")).toBe(true);
});

test("값이 없는 분은 선을 이어 그리지 않고 끊김 구간에만 빗금을 긋는다", () => {
  const withBreak = frameFromRows([
    { minute: 540, main: 100 },
    { minute: 541, main: 101 },
    { minute: 600, main: 102, broken: true },
    { minute: 601, main: 103 },
  ]);
  const hatched = draw(withBreak);
  expect(named(hatched.calls, "clip")).toHaveLength(1);
  const plain = draw(frameFromRows(rows(4)));
  expect(named(plain.calls, "clip")).toHaveLength(0);
});

test("포인터가 있으면 세로선과 점을 더한다", () => {
  const without = draw();
  const withCursor = draw(frameFromRows(rows(5)), { cursorIndex: 2 });
  expect(named(withCursor.calls, "arc").length).toBe(named(without.calls, "arc").length + 2);
  expect(named(withCursor.calls, "stroke").length).toBe(named(without.calls, "stroke").length + 1);
});

test("좁은 창에서는 값 축 글자를 빼고 끝값 꼬리표만 그린다", () => {
  const wide = draw(undefined, { width: 400 });
  const narrow = draw(undefined, { width: 220 });
  expect(named(narrow.calls, "fillText").length).toBeLessThan(named(wide.calls, "fillText").length);
  expect(named(narrow.calls, "fillText").some((call) => call.args[0] === "104.0%")).toBe(true);
});

test("점이 없으면 눈금만 그리고 꼬리표·막대는 그리지 않는다", () => {
  const { calls } = draw(frameFromRows([]));
  expect(named(calls, "fillRect")).toHaveLength(0);
  expect(named(calls, "arc")).toHaveLength(0);
});
