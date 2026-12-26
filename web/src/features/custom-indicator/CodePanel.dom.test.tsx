// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomIndicatorInput } from "../../api/generated/CustomIndicatorInput";
import * as api from "../../api/customIndicators";
import type { IndicatorConfig } from "../../chart/settings";
import { useCustomIndicatorPanel, type CustomCodeTarget } from "../../stores/customIndicatorPanel";
import { resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import { ensureCustomIndicators, saveEntry, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { installDomShims } from "../../test/domSetup";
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
  installDomShims();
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
  render(<CodePanel />);
  await editorText();
  await act(async () => {});
}

it("기본 지표에서 숫자 단추를 한 번 누르고 되돌리기를 한 번 누르면 원본이다", async () => {
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  fireEvent.click(screen.getByRole("button", { name: "5 봉 수 늘리기" }));
  expect(lines().map((config) => config.spec)).toMatchObject([{ kind: "ma", period: 6 }, { kind: "ma", period: 20 }]);
  fireEvent.click(screen.getByRole("button", { name: "되돌리기" }));
  expect(lines().map((config) => config.spec)).toMatchObject([{ kind: "ma", period: 5 }, { kind: "ma", period: 20 }]);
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
  render(<CodePanel />);

  expect((await editorText()).textContent).toBe("plot(sma(close, 7");
  expect(sent).toEqual([]);
  expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
});

const target = () => useCustomIndicatorPanel.getState().target;
const press = async (name: string | RegExp) => {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
};
const restore = () => act(async () => void fireEvent.click(within(screen.getByRole("dialog", { name: "지표 불러오기" })).getByRole("button", { name: "되돌리기" })));
const names = () => useCustomIndicators.getState().entries.map((entry) => entry.name);

it("불러오기에서 차트에 없던 기본 지표를 고르면 차트에 넣으면서 열고, 닫아도 남는다", async () => {
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  await press("불러오기");
  await act(async () => void fireEvent.click(within(screen.getByRole("dialog", { name: "지표 불러오기" })).getByRole("button", { name: /^RSI/ })));
  expect(lines().map((config) => config.spec.kind)).toEqual(["ma", "ma", "rsi"]);
  expect((await editorText()).textContent).toContain("rsi(close, 14)");
  await press("닫기");
  expect(lines().map((config) => config.spec.kind)).toEqual(["ma", "ma", "rsi"]);
  expect(names()).toEqual([]);
});

it("불러오기에서 내 지표를 복사하고 지우고 되돌리며, 지금 연 지표를 지우면 빈 새 지표로 남는다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId: null, cellId: CELL });
  await press("불러오기");
  await press("내 것 복사");
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));
  await press("내 것 복사본 지우기");
  await waitFor(() => expect(names()).toEqual(["내 것"]));
  await restore();
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));

  await press("내 것 지우기");
  await waitFor(() => expect(names()).toEqual(["내 것 복사본"]));
  expect(target()).toMatchObject({ kind: "new" });
  expect((await screen.findByLabelText<HTMLInputElement>("지표 이름")).value).toBe("새 지표");
  await restore();
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));
});

it("새로 만들기는 빈 코드를 바로 열고, 복사본 만들기는 기본 지표 자리를 복사본으로 바꾼다", async () => {
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  await press("복사본 만들기");
  await waitFor(() => expect(names()).toEqual(["내 이동평균"]));
  expect(lines().map((config) => config.spec.kind)).toEqual(["custom"]);
  await press("새로 만들기");
  expect((await screen.findByLabelText<HTMLInputElement>("지표 이름")).value).toBe("새 지표");
  expect(screen.getByRole("status").textContent).toBe("코드를 넣으면 내 지표에 저장됩니다");
  expect(names()).toEqual(["내 이동평균"]);
});

it("서버가 지우기를 거절하면 불러오기 목록에 지웠다고 남기지 않는다", async () => {
  const held = { id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([held]);
  let refuse!: (error: Error) => void;
  vi.spyOn(api, "deleteCustomIndicator").mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
  usePersistStore.setState({ phase: { kind: "ready" } });
  await act(() => ensureCustomIndicators());
  await open({ kind: "builtin", configId: "m5", cellId: CELL });
  fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
  fireEvent.click(await screen.findByRole("button", { name: "내 것 지우기" }));
  expect(screen.getByText("‘내 것’ 지움")).toBeTruthy();
  await act(async () => refuse(new Error("거절")));
  await screen.findByRole("button", { name: "내 것 지우기" });
  expect(screen.queryByText("‘내 것’ 지움")).toBeNull();
});
