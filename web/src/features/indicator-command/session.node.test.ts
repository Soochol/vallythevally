import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { colorsFrom, placementOf } from "../../chart/indicators/kinds";
import { parseChartSettings, shownScale } from "../../chart/settings";
import { startAutosave, type Autosave } from "../../persist/autosave";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import init, { validateSpec } from "../../wasm/indicators/indicators.js";
import { checkForm } from "../indicator-dialog/indicatorForm";
import { executeCommand } from "./execute";
import { parseIndicatorInput } from "./parseInput";
import { previewSettings, useIndicatorPreview } from "./preview";
import { createLayoutReceipt } from "../../persist/layoutReceipt";

let autosave: Autosave;
let puts: unknown[];
const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const settings = () => chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings;

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/indicators/indicators_bg.wasm", import.meta.url)) });
});
beforeEach(() => {
  vi.useFakeTimers();
  puts = [];
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useIndicatorPreview.getState().set(CELL, null);
  autosave = startAutosave({ put: async (_, json) => { puts.push(JSON.parse(json)); }, toast: () => {}, revisions: { layout: 0, ui: 0, watchlist: 0 }, unsaved: () => undefined, receipt: createLayoutReceipt() });
});
afterEach(() => { autosave.stop(); useIndicatorPreview.getState().set(CELL, null); vi.useRealTimers(); });

function add(input: string) {
  const candidate = parseIndicatorInput(input)[0];
  if (!candidate) throw new Error("추가 후보가 없습니다");
  expect(candidate.errors).toEqual([]);
  const checked = checkForm(candidate.form, (spec) => validateSpec(JSON.stringify(spec)));
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  expect(executeCommand(CELL, { kind: "indicator", id: null, spec: checked.spec, style: { colors: colorsFrom(checked.spec, "ind-2"), width: 1 }, placement: placementOf(checked.spec) })).toBe(true);
}

test("입력으로 여러 지표를 계속 추가하고 확정한 설정만 저장·복원한다", async () => {
  for (const input of ["이평 20", "bb 20 2", "rsi", "이평 20"]) add(input);
  expect(settings().indicators.map((config) => config.spec.kind)).toEqual(["volume", "ma", "ma", "ma", "ma", "ma", "ma", "bollinger", "rsi", "ma"]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({
    windows: [
      {
        chartSettings: {
          indicators: [
            { spec: { kind: "volume", maPeriod: null } },
            { spec: { kind: "ma", period: 5 } },
            { spec: { kind: "ma", period: 10 } },
            { spec: { kind: "ma", period: 20 } },
            { spec: { kind: "ma", period: 60 } },
            { spec: { kind: "ma", period: 120 } },
            { spec: { kind: "ma", period: 20 } },
            { spec: { kind: "bollinger", period: 20, k: 2 } },
            { spec: { kind: "rsi", period: 14 } },
            { spec: { kind: "ma", period: 20 } },
          ],
        },
      },
      { kind: "watchlist" },
      { kind: "screener" },
    ],
  });
  expect(parseChartSettings(JSON.parse(JSON.stringify(settings())))).toEqual(settings());
});

test("추가·편집 미리보기를 취소하면 원본 설정으로 돌아가고 autosave는 호출하지 않는다", async () => {
  const original = structuredClone(settings());
  const preview = { kind: "add", id: "preview", panelId: "preview-pane", spec: { kind: "ma", method: "sma", period: 9 }, style: { colors: ["ind-2"], width: 5 }, placement: "price" } as const;
  useIndicatorPreview.getState().set(CELL, { ...preview, style: { colors: ["ind-2"], width: 5 } });
  expect(previewSettings(settings(), useIndicatorPreview.getState().current!.preview).indicators.at(-1)?.spec).toEqual(preview.spec);
  await vi.advanceTimersByTimeAsync(5000);
  const current = settings().indicators[0]!;
  useIndicatorPreview.getState().set(CELL, { kind: "edit", id: current.id, panelId: "preview-pane", spec: { kind: "volume", maPeriod: 60 }, style: { colors: ["ind-3"], width: 3 }, placement: "panel" });
  expect(previewSettings(settings(), useIndicatorPreview.getState().current!.preview).indicators[0]?.spec).toEqual({ kind: "volume", maPeriod: 60 });
  useIndicatorPreview.getState().set(CELL, null);
  await vi.advanceTimersByTimeAsync(5000);
  expect(previewSettings(settings(), null)).toEqual(original);
  expect(settings()).toEqual(original);
  expect(puts).toEqual([]);
});

test("띄운 지표를 숨기고 지워도 나머지 지표와 패널은 보존한다", async () => {
  add("이평 5");
  const id = settings().indicators.at(-1)!.id;
  useLayoutStore.getState().updateIndicator(CELL, id, { visible: false });
  expect(settings().indicators.at(-1)?.visible).toBe(false);
  useLayoutStore.getState().removeIndicator(CELL, id);
  await vi.advanceTimersByTimeAsync(1100);
  expect(settings()).toEqual(chartWindows(DEFAULT_LAYOUT)[0]!.chartSettings);
  expect(puts).toHaveLength(1);
});

test("비교 종목 추가는 중복·현재 종목·4번째를 막고 % 축과 저장 복원을 유지한다", async () => {
  for (const code of ["000660", "006400", "IDX:001"]) expect(executeCommand(CELL, { kind: "compare", code })).toBe(true);
  for (const code of ["000660", "005930", "035420"]) expect(executeCommand(CELL, { kind: "compare", code })).toBe(false);
  expect(shownScale(settings())).toBe("percent");
  expect(settings().compare).toEqual(["000660", "006400", "IDX:001"]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(puts).toHaveLength(1);
  expect(parseChartSettings(JSON.parse(JSON.stringify(settings()))).compare).toEqual(settings().compare);
});

test("편집 확정은 기존 id에만 적용하고 삭제된 지표를 다시 만들지 않는다", () => {
  const baselineCount = settings().indicators.length;
  add("이평 5");
  const id = settings().indicators.at(-1)!.id;
  expect(executeCommand(CELL, { kind: "indicator", id, spec: { kind: "ma", method: "sma", period: 9 }, style: { colors: ["ind-4"], width: 5 }, placement: "price" })).toBe(true);
  expect(settings().indicators.at(-1)).toMatchObject({ id, spec: { kind: "ma", period: 9 }, style: { width: 5 } });
  useLayoutStore.getState().removeIndicator(CELL, id);
  expect(executeCommand(CELL, { kind: "indicator", id, spec: { kind: "ma", method: "sma", period: 12 }, style: { colors: ["ind-4"], width: 5 }, placement: "price" })).toBe(false);
  expect(settings().indicators).toHaveLength(baselineCount);
});
