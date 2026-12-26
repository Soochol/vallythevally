import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, visibleToasts } from "../../stores/selection";
import init, * as script from "../../wasm/script/script.js";
import { toggleCustomIndicator } from "./customActions";
import { planCustom } from "./finderModel";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const entryOf = (source: string): LibraryEntry => {
  const read = script.analyzeIndicator(source);
  return { id: "mine", name: "조건만", source, look: { place: null, plots: [] }, revision: 1, definition: read.ok ? { name: "조건만", source, ...read.indicator } : null };
};

describe("그리는 것이 없는 지표", () => {
  it("저장할 수 있는 코드이지만 차트에는 넣지 않고 그릴 것이 없다고 알린다", () => {
    const entry = entryOf("signal = close > open");
    expect(entry.definition?.choices.map((choice) => choice.name)).toEqual(["signal"]);
    expect(planCustom([], entry, () => [])).toBeNull();

    const layout = structuredClone(DEFAULT_LAYOUT);
    useLayoutStore.getState().load(layout);
    const cell = chartWindows(useLayoutStore.getState().layout)[0]!;
    const before = cell.chartSettings.indicators.length;
    toggleCustomIndicator(cell.id, entry);
    expect(chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators).toHaveLength(before);
    expect(visibleToasts(useSelectionStore.getState()).map((toast) => toast.text)).toEqual(["‘조건만’ 지표에는 차트에 그릴 것이 없습니다"]);
  });

  it("그리는 지표는 그대로 넣는다", () => {
    expect(planCustom([], entryOf('plot(close, "종가")'), () => [])?.type).toBe("add");
  });
});
