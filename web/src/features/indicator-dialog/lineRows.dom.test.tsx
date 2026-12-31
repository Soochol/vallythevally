// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { KINDS, partColor, type IndicatorKind, type IndicatorSpec } from "../../chart/indicators/kinds";
import { lineDashOf, lineGroupsOf, lineWidthOf } from "../../chart/indicators/lineLook";
import { parseChartSettings, type IndicatorConfig } from "../../chart/settings";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { startDraft } from "./indicatorForm";
import { useIndicatorEditor } from "./IndicatorEditor";
import { IndicatorSettingsForm } from "./IndicatorSettingsForm";
import { lineRowsOf, paintAllLines, paintLine, switchLine } from "./lineRows";
import { useShownSettings } from "../indicator-command/preview";

const KINDS_WITH_LINES = (Object.keys(KINDS) as IndicatorKind[]).filter((kind) => lineGroupsOf(kind).length > 0);
const cell = () => chartWindows(useLayoutStore.getState().layout)[0]!;
const saved = (id: string) => cell().chartSettings.indicators.find((item) => item.id === id)!;
const rowOf = (draft: Parameters<typeof lineRowsOf>[0], label: string) => lineRowsOf(draft).find((row) => row.label === label)!;

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

beforeEach(() => {
  installDomShims();
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
});
resetDomAfterEach();

function Harness({ initial }: { initial: IndicatorConfig }) {
  const { draft, change, peek, check } = useIndicatorEditor(cell().id, initial);
  const { settings } = useShownSettings(cell().id, useLayoutStore(() => cell().chartSettings));
  return (
    <>
      <output data-testid="shown">{JSON.stringify(settings.indicators.find((item) => item.id === initial.id)?.style)}</output>
      <IndicatorSettingsForm draft={draft} errors={check.errors} onChange={change} onPeek={peek} lineSample={false} />
    </>
  );
}

function open(spec: IndicatorSpec, colors: IndicatorConfig["style"]["colors"] = ["ind-1"]) {
  const place = KINDS[spec.kind].place === "price" ? "price" : "panel";
  const id = useLayoutStore.getState().addIndicator(cell().id, spec, { colors, width: 1 }, place)!;
  render(<Harness initial={saved(id)} />);
  return id;
}

test("선을 나눠 고르는 지표는 일곱 가지다", () => {
  expect(new Set(KINDS_WITH_LINES)).toEqual(new Set(["bollinger", "ichimoku", "anchoredVwap", "macd", "stochSlow", "rsi", "tickCvd"]));
});

test("볼린저 밴드는 선 하나만 색·굵기·모양이 바뀌고 다른 선은 그대로다", async () => {
  const id = open(KINDS.bollinger.defaults);
  const before = saved(id);
  fireEvent.click(screen.getByRole("button", { name: "상단 색·굵기·모양" }));
  fireEvent.click(screen.getByRole("button", { name: "청록 #00A993" }));
  fireEvent.click(screen.getByRole("button", { name: "3px" }));
  fireEvent.click(screen.getByRole("button", { name: "점선" }));
  await waitFor(() => expect(lineDashOf(saved(id), "upper")).toBe("dotted"));
  const after = saved(id);
  expect(partColor(after.spec, after.style.colors, "upper")).toBe("pal-teal-base");
  expect(lineWidthOf(after, "upper")).toBe(3);
  for (const line of ["middle", "lower"] as const) {
    expect(partColor(after.spec, after.style.colors, line)).toBe(partColor(before.spec, before.style.colors, line));
    expect(lineWidthOf(after, line)).toBe(1);
    expect(lineDashOf(after, line)).toBe("solid");
  }
  expect(parseChartSettings(JSON.parse(JSON.stringify(cell().chartSettings)))!.indicators.find((item) => item.id === id)!.style).toEqual(after.style);
});

test("색을 가리키면 저장하지 않고 차트에만 보이고 벗어나면 돌아온다", async () => {
  const id = open(KINDS.bollinger.defaults);
  const before = saved(id).style;
  fireEvent.click(screen.getByRole("button", { name: "중심 색·굵기·모양" }));
  const group = screen.getByRole("group", { name: "중심 굵기" });
  fireEvent.pointerEnter(within(group).getByRole("button", { name: "5px" }));
  await waitFor(() => expect(screen.getByTestId("shown").textContent).toContain('"middle":{"width":5}'));
  expect(saved(id).style).toEqual(before);
  fireEvent.pointerLeave(group);
  await waitFor(() => expect(screen.getByTestId("shown").textContent).not.toContain('"middle"'));
});

test.each(KINDS_WITH_LINES.filter((kind) => kind !== "ichimoku"))("%s는 마지막 남은 선을 끌 수 없다", (kind) => {
  let draft = startDraft(null, kind);
  for (const { label } of lineRowsOf(draft).slice(1)) if (rowOf(draft, label).on) draft = switchLine(draft, rowOf(draft, label), false);
  expect(lineRowsOf(draft).map((row) => [row.on, row.locked])[0]).toEqual([true, true]);
  expect(lineRowsOf(draft).slice(1).every((row) => !row.on)).toBe(true);
});

test("VWAP 밴드가 꺼진 차트에서 ±1σ만 켜면 ±2σ는 꺼진 채로 남는다", () => {
  const off = startDraft({ id: "v", spec: { ...KINDS.anchoredVwap.defaults, showBands: false }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } } as IndicatorConfig, "anchoredVwap");
  const on = switchLine(off, rowOf(off, "±1σ"), true);
  expect(lineRowsOf(on).map((row) => row.on)).toEqual([true, true, false]);
  const both = switchLine(on, rowOf(on, "±2σ"), true);
  expect(lineRowsOf(both).map((row) => row.on)).toEqual([true, true, true]);
});

test("계층별 CVD에서 가운데 계층을 켜도 이미 켠 계층의 색은 그대로다", () => {
  const start = paintLine(startDraft(null, "tickCvd"), { parts: ["cvdRetail"] }, { color: "pal-teal-base" });
  const colorOf = (draft: typeof start, label: string) => rowOf(draft, label).paint!.color;
  const next = switchLine(start, rowOf(start, "대형(3천만~1억)"), true);
  expect(colorOf(next, "소형(5백만 미만)")).toBe("pal-teal-base");
  expect(colorOf(next, "초대형(1억+)")).toBe(colorOf(start, "초대형(1억+)"));
  expect(new Set(lineRowsOf(next).filter((row) => row.on).map((row) => row.paint!.color)).size).toBe(3);
});

test("점선 색을 쓰던 선은 색만 바꿔도 파선으로 남고, 실선을 고르면 실선이 된다", () => {
  const start = startDraft({ id: "b", spec: KINDS.bollinger.defaults, panel: "price", visible: true, style: { colors: ["ind-17", "ind-18", "ind-19"], width: 1 } }, "bollinger");
  expect(rowOf(start, "상단").paint!.dash).toBe("dashed");
  const recolored = paintLine(start, { parts: ["upper"] }, { color: "pal-teal-base" });
  expect(rowOf(recolored, "상단").paint).toMatchObject({ color: "pal-teal-base", dash: "dashed" });
  expect(rowOf(paintLine(start, { parts: ["upper"] }, { dash: "solid" }), "상단").paint).toMatchObject({ color: "ind-17", dash: "solid" });
});

test("모두 한 번에는 고른 값만 모든 선에 넣고 나머지는 선마다 지킨다", () => {
  const start = paintLine(startDraft(null, "ichimoku"), { parts: ["base"] }, { dash: "dotted" });
  const wide = paintAllLines(start, { width: 3 });
  expect(lineRowsOf(wide).map((row) => row.paint!.width)).toEqual([3, 3, 3, 3, 3]);
  expect(lineRowsOf(wide).map((row) => row.paint!.dash)).toEqual(["solid", "dotted", "solid", "solid", "dashed"]);
  expect(lineRowsOf(paintAllLines(wide, { color: "pal-teal-base" })).map((row) => row.paint!.color)).toEqual(Array(5).fill("pal-teal-base"));
});

test("거래량은 기준을 바꾸면 줄 이름이 바뀌고, 고른 색은 되돌리기로 지운다", async () => {
  const id = open(KINDS.volume.defaults);
  expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "거래량 증감" }));
  fireEvent.click(screen.getByRole("button", { name: /^늘어난 봉 색/ }));
  fireEvent.click(screen.getByRole("button", { name: "청록 #00A993" }));
  await waitFor(() => expect(saved(id).style.sign).toEqual({ basis: "change", up: "pal-teal-base" }));
  fireEvent.click(screen.getByRole("button", { name: "한 색" }));
  expect(screen.getByRole("button", { name: /^막대 색/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
  await waitFor(() => expect(saved(id).style).not.toHaveProperty("sign"));
});
