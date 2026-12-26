import { beforeEach, expect, test, vi } from "vitest";
import { addIndicator, type IndicatorConfig } from "../../chart/settings";
import { clearSettingsHistory, undoChartSettings, watchChartSettings } from "../../chart/settingsHistory";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useIndicatorPreview } from "./preview";
import { GHOST_LINGER_MS, useIndicatorGhost } from "./ghost";
import { indicatorScrub } from "./scrub";

vi.mock("../../chart/indicators/validate", () => ({ loadValidator: () => Promise.resolve(() => ({ ok: true })) }));

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const cell = () => chartWindows(useLayoutStore.getState().layout).find((candidate) => candidate.id === CELL)!;
const indicator = (): IndicatorConfig => cell().chartSettings.indicators.find((i) => i.id === "scrubbed")!;
const periodOf = (spec: IndicatorConfig["spec"]) => (spec.kind === "ma" ? spec.period : null);
const preview = () => useIndicatorPreview.getState().current?.preview ?? null;

let stop = () => {};
beforeEach(() => {
  stop();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useIndicatorPreview.getState().set(CELL, null);
  useIndicatorGhost.setState({ current: null });
  const settings = cell().chartSettings;
  let next = 0;
  useLayoutStore.getState().setChartSettings(CELL, addIndicator(settings, { kind: "ma", method: "sma", period: 20 }, { colors: ["ind-1"], width: 1 }, () => (next++ === 0 ? "scrubbed" : "panel"), "price").settings);
  clearSettingsHistory();
  stop = watchChartSettings(() => 0);
});

test("끄는 동안에는 미리보기만 바뀌고, 놓으면 미리보기의 설정이 한 번에 저장된다", async () => {
  const saved = indicator().spec;
  const drag = indicatorScrub(CELL, "scrubbed", "period").drag()!;
  drag.move(30);
  drag.move(36);
  await Promise.resolve();
  const shown = preview()!.spec;
  expect(periodOf(shown)).toBe(26);
  expect(indicator().spec).toBe(saved);

  drag.commit();

  expect(indicator().spec).toBe(shown);
  expect(preview()).toBeNull();
  expect(undoChartSettings({ kind: "open" })).toBe(true);
  expect(periodOf(indicator().spec)).toBe(20);
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});

test("취소하면 미리보기만 지워지고 되돌릴 것이 없다", async () => {
  const saved = indicator().spec;
  const drag = indicatorScrub(CELL, "scrubbed", "period").drag()!;
  drag.move(36);
  await Promise.resolve();
  drag.cancel();
  expect(preview()).toBeNull();
  expect(indicator().spec).toBe(saved);
  expect(undoChartSettings({ kind: "open" })).toBe(false);
});

test.each([
  ["봉 주기가 바뀌면", () => useLayoutStore.getState().setPeriod(CELL, "W")],
  ["지표가 사라지면", () => useLayoutStore.getState().removeIndicator(CELL, "scrubbed")],
])("%s 끌던 값을 버린다", async (_name, change) => {
  const drag = indicatorScrub(CELL, "scrubbed", "period").drag()!;
  drag.move(36);
  await Promise.resolve();
  expect(periodOf(preview()!.spec)).toBe(26);

  change();

  expect(preview()).toBeNull();
  drag.move(60);
  drag.commit();
  expect(preview()).toBeNull();
  expect(cell().chartSettings.indicators.filter((i) => periodOf(i.spec) === 26)).toEqual([]);
});

const ghostPeriod = () => {
  const ghost = useIndicatorGhost.getState().current;
  return ghost ? periodOf(ghost.config.spec) : null;
};

test.each([
  ["놓으면", "commit"],
  ["취소하면", "cancel"],
] as const)("끄는 동안 바꾸기 전 선을 겹치고 %s 지운다", async (_name, end) => {
  const drag = indicatorScrub(CELL, "scrubbed", "period").drag()!;
  expect(ghostPeriod()).toBeNull();
  drag.move(30);
  drag.move(60);
  await Promise.resolve();
  expect(ghostPeriod()).toBe(20);

  drag[end]();
  await Promise.resolve();

  expect(ghostPeriod()).toBeNull();
});

test("키로 한 칸씩 바꾸면 처음 값의 선을 겹쳐 두었다가 마지막 누름 뒤 잠시 있다가 지운다", async () => {
  vi.useFakeTimers();
  try {
    const scrub = indicatorScrub(CELL, "scrubbed", "period");
    scrub.step(1);
    await vi.advanceTimersByTimeAsync(GHOST_LINGER_MS - 1);
    scrub.step(1);
    await vi.advanceTimersByTimeAsync(GHOST_LINGER_MS - 1);
    expect(periodOf(indicator().spec)).toBe(22);
    expect(ghostPeriod()).toBe(20);
    await vi.advanceTimersByTimeAsync(1);
    expect(ghostPeriod()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("휴대폰 폭에서는 끌기를 시작하지 않는다", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  expect(indicatorScrub(CELL, "scrubbed", "period").drag()).toBeNull();
});
