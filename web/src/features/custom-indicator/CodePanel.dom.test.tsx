// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomIndicatorInput } from "../../api/generated/CustomIndicatorInput";
import * as api from "../../api/customIndicators";
import type { IndicatorConfig } from "../../chart/settings";
import { useCustomIndicatorPanel, type CustomCodeTarget } from "../../stores/customIndicatorPanel";
import { resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import { ensureCustomIndicators, saveEntry } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { CodePanel } from "./CodePanel";

const loaded = vi.hoisted(() => {
  const module = async () => {
    const script = await import("../../wasm/script/script.js");
    const { default: inlined } = await import("../../wasm/script/script_bg.wasm?url&inline");
    script.initSync({ module: Uint8Array.from(atob(inlined.slice(inlined.indexOf(",") + 1)), (char) => char.charCodeAt(0)) });
    return script;
  };
  return { module };
});

vi.mock("./language", async () => {
  const { indicatorLanguage } = await import("./indicatorLanguage");
  const language = indicatorLanguage(await loaded.module());
  return { useIndicatorLanguage: () => language, loadIndicatorLanguage: () => Promise.resolve(language) };
});

vi.mock("../../lib/customDefiner", async () => {
  const script = await loaded.module();
  return {
    loadCustomDefiner: () => Promise.resolve((name: string, source: string) => {
      const read = script.analyzeIndicator(source);
      return read.ok ? { name, source, ...read.indicator } : null;
    }),
  };
});

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const lines = () => chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators;
const ma = (id: string, period: number): IndicatorConfig => ({ id, spec: { kind: "ma", method: "sma", period }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } });
const SOURCE = 'n = param(20, 5, 120, label="기간")\nplot(sma(close, n), "평균")';

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  usePersistStore.setState({ phase: { kind: "visitor" } });
  resetCustomIndicators();
  const layout = structuredClone(DEFAULT_LAYOUT);
  chartWindows(layout)[0]!.chartSettings.indicators = [ma("m5", 5), ma("m20", 20)];
  useLayoutStore.getState().load(layout);
  await ensureCustomIndicators();
});

afterEach(() => {
  useCustomIndicatorPanel.getState().close();
  cleanup();
  vi.restoreAllMocks();
  usePersistStore.setState({ phase: { kind: "restoring" } });
});

const editorText = () => screen.findByRole("textbox", { name: "지표 코드" });

async function open(target: CustomCodeTarget) {
  useCustomIndicatorPanel.getState().openCode(target);
  render(<CodePanel containerRef={{ current: null }} />);
  await editorText();
  await act(async () => {});
}

it("기본 지표에서 숫자 단추를 한 번 누르고 되돌리기를 한 번 누르면 원본이다", async () => {
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  fireEvent.click(screen.getByRole("button", { name: "5 봉 수 늘리기" }));
  expect(lines().map((config) => config.spec.kind)).toEqual(["custom"]);
  fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
  expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
});

it("고른 숫자보다 좁게 범위를 고치면 조절 막대는 차트가 쓰는 값을 보인다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] } });
  const configId = useLayoutStore.getState().addIndicator(CELL, { kind: "custom", indicatorId: "mine", params: { n: 50 }, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE.replace("120", "30"), look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId, cellId: CELL });
  expect(screen.getByRole("slider", { name: "기간" }).parentElement!.textContent).toContain("30");
});

it("기본 지표에서 쓰던 틀린 코드는 로그인한 뒤에 판이 다시 열려 남아 있고 문서는 만들지 않는다", async () => {
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  const view = EditorView.findFromDOM(await editorText())!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "plot(sma(close, 7" } }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  cleanup();

  const sent: CustomIndicatorInput[] = [];
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    sent.push(input);
    return { ...input, updatedAt: 1 };
  });
  useCustomIndicatorPanel.setState({ target: null, resume: true });
  usePersistStore.setState({ phase: { kind: "ready" } });
  render(<CodePanel containerRef={{ current: null }} />);

  expect((await editorText()).textContent).toBe("plot(sma(close, 7");
  expect(sent).toEqual([]);
  expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
});
