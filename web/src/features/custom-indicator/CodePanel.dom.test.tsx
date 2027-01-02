// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomIndicatorInput } from "../../api/generated/CustomIndicatorInput";
import * as api from "../../api/customIndicators";
import type { Condition } from "../../api/generated/Condition";
import * as screenerApi from "../../api/screener";
import type { IndicatorConfig } from "../../chart/settings";
import { DEFAULT_CODE_PANEL_LAYOUT, useCodePanelLayout } from "../../persist/codePanelLayout";
import { useCodePanel, type IndicatorCodeTarget } from "../../stores/codePanel";
import { resetCustomIndicators } from "../../stores/customIndicatorLibrary";
import { ensureCustomIndicators, MAX_CUSTOM_INDICATORS, saveEntry, useCustomIndicators } from "../../stores/customIndicators";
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
    judgeCustomNow: () => null,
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
  useCodePanel.getState().close();
  useCodePanelLayout.setState(DEFAULT_CODE_PANEL_LAYOUT);
  cleanup();
  vi.restoreAllMocks();
  usePersistStore.setState({ phase: { kind: "restoring" } });
});

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>{children}</QueryClientProvider></MemoryRouter>;

const editorText = () => screen.findByRole("textbox", { name: "지표 코드" });

async function open(target: IndicatorCodeTarget) {
  useCodePanel.getState().openCode(target);
  render(<CodePanel />, { wrapper });
  await editorText();
  await act(async () => {});
}

it("고른 숫자보다 좁게 범위를 고치면 조절 막대는 차트가 쓰는 값을 보인다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] } });
  const configId = useLayoutStore.getState().addIndicator(CELL, { kind: "custom", indicatorId: "mine", params: { n: 50 }, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE.replace("120", "30"), look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId, chart: CELL, beside: CELL });
  expect(screen.getByRole("slider", { name: "기간" }).parentElement!.textContent).toContain("30");
});

it("기본 지표에서 쓰던 틀린 코드는 로그인한 뒤에 판이 다시 열려 남아 있고 문서는 만들지 않는다", async () => {
  await open({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
  const view = EditorView.findFromDOM(await editorText())!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "plot(sma(close, 7" } }));
  fireEvent.click(screen.getByRole("button", { name: "로그인하고 저장" }));
  cleanup();

  const sent: CustomIndicatorInput[] = [];
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([]);
  vi.spyOn(api, "saveCustomIndicator").mockImplementation(async (input) => {
    sent.push(input);
    return { ...input, updatedAt: 1 };
  });
  useCodePanel.setState({ target: null, resume: true });
  usePersistStore.setState({ phase: { kind: "ready" } });
  render(<CodePanel />, { wrapper });

  expect((await editorText()).textContent).toBe("plot(sma(close, 7");
  expect(sent).toEqual([]);
  expect(lines().map((config) => config.id)).toEqual(["m5", "m20"]);
});

it.each([["모두 지우면", ""], ["주석만 남기면", "# 설명만 남김\n"]])("저장한 내 지표의 코드를 %s 까닭을 알리고 마지막으로 되던 코드를 남긴다", async (_, emptied) => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  const view = EditorView.findFromDOM(await editorText())!;
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: emptied } }));

  expect((await screen.findAllByText(/지표 코드가 비어 있습니다/, undefined, { timeout: 5000 })).length).toBeGreaterThan(0);
  expect(useCustomIndicators.getState().entries.map((entry) => entry.source)).toEqual([SOURCE]);
});

const target = () => useCodePanel.getState().target;
const press = async (name: string | RegExp) => {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
};
const restore = () => act(async () => void fireEvent.click(within(screen.getByRole("dialog", { name: "지표 불러오기" })).getByRole("button", { name: "되돌리기" })));
const pressMine = async (name: string) => {
  const mine = screen.getByRole("region", { name: "내 지표" });
  await act(async () => void fireEvent.click(within(mine).getByRole("button", { name })));
};
const names = () => useCustomIndicators.getState().entries.map((entry) => entry.name);

it("불러오기에서 차트에 없던 기본 지표를 고르면 차트에 넣으면서 열고, 닫아도 남는다", async () => {
  await open({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
  await press("불러오기");
  await act(async () => void fireEvent.click(within(screen.getByRole("dialog", { name: "지표 불러오기" })).getByRole("button", { name: /^RSI/ })));
  expect(lines().map((config) => config.spec.kind)).toEqual(["ma", "ma", "rsi"]);
  expect((await editorText()).textContent).toContain("rsi(close, 14)");
  await press("닫기");
  expect(lines().map((config) => config.spec.kind)).toEqual(["ma", "ma", "rsi"]);
  expect(names()).toEqual([]);
});

it("불러오기에서 내 지표를 복사하고, 복사본을 지우고 되돌린다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  await press("불러오기");
  await pressMine("내 것 복사");
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));
  await pressMine("내 것 복사본 지우기");
  await waitFor(() => expect(names()).toEqual(["내 것"]));
  await restore();
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));
});

it("불러오기에서 지금 연 지표를 지우면 빈 새 지표로 남고, 되돌리면 목록에 다시 생긴다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
  await saveEntry({ id: "copy", name: "내 것 복사본", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
  useCodePanelLayout.setState({ dictionaryOpen: false });
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  await press("불러오기");
  await pressMine("내 것 지우기");
  await waitFor(() => expect(names()).toEqual(["내 것 복사본"]));
  expect(target()).toMatchObject({ kind: "new" });
  expect((await screen.findByLabelText<HTMLInputElement>("지표 이름")).value).toBe("새 지표");
  await restore();
  await waitFor(() => expect([...names()].sort()).toEqual(["내 것", "내 것 복사본"]));
});

it("새로 만들기는 빈 코드를 바로 열고, 복사본 만들기는 기본 지표 자리를 복사본으로 바꾼다", async () => {
  await open({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
  await press("더 보기");
  await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "복사본 만들기" })));
  await waitFor(() => expect(names()).toEqual(["이동평균 2"]));
  expect(lines().map((config) => config.spec.kind)).toEqual(["custom"]);
  await press("불러오기");
  await press("새로 만들기");
  expect((await screen.findByLabelText<HTMLInputElement>("지표 이름")).value).toBe("새 지표");
  expect(screen.getByRole("status").textContent).toBe("코드를 넣으면 저장됨");
  expect(names()).toEqual(["이동평균 2"]);
});

const pickMore = async (name: RegExp) => {
  await press("더 보기");
  await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name })));
};

it("더 보기의 지우기는 빈 새 지표로 넘어가며 알리고, 되돌리면 지운 지표를 다시 연다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, description: "설명", look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  await pickMore(/^지우기/);
  await waitFor(() => expect(names()).toEqual([]));
  expect(target()).toMatchObject({ kind: "new" });
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("‘내 것’ 지움"));
  await press("지운 지표 되돌리기");
  await waitFor(() => expect(target()).toMatchObject({ kind: "mine", indicatorId: "mine" }));
  expect((await screen.findByLabelText<HTMLInputElement>("지표 이름")).value).toBe("내 것");
  expect(names()).toEqual(["내 것"]);
});

it("이 차트에서 빼면 내 지표는 남고, 다시 넣을 수 있다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] } });
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: CELL, beside: CELL });
  const kinds = () => lines().map((config) => config.spec.kind);
  await pickMore(/^이 차트에 넣기/);
  expect(kinds()).toEqual(["ma", "ma", "custom"]);
  await pickMore(/^이 차트에서 빼기/);
  expect(kinds()).toEqual(["ma", "ma"]);
  expect(names()).toEqual(["내 것"]);
});

it("기본 지표의 더 보기에는 지우기와 처음 코드로가 없다", async () => {
  await open({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
  await press("더 보기");
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["복사본 만들기", "코드 전체 복사", "서식 맞추기", "이 차트에서 빼기"]);
});

it("서버가 지우기를 거절하면 불러오기 목록에 지웠다고 남기지 않는다", async () => {
  const held = { id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue([held]);
  let refuse!: (error: Error) => void;
  vi.spyOn(api, "deleteCustomIndicator").mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
  usePersistStore.setState({ phase: { kind: "ready" } });
  await act(() => ensureCustomIndicators());
  await open({ kind: "builtin", configId: "m5", chart: CELL, beside: CELL });
  fireEvent.click(screen.getByRole("button", { name: "불러오기" }));
  fireEvent.click(await screen.findByRole("button", { name: "내 것 지우기" }));
  expect(screen.getByText("‘내 것’ 지움")).toBeTruthy();
  await act(async () => refuse(new Error("거절")));
  await screen.findByRole("button", { name: "내 것 지우기" });
  expect(screen.queryByText("‘내 것’ 지움")).toBeNull();
});

it("그릴 차트 없이 연 내 지표는 차트에 넣는 단추가 없고, 불러오기에는 내 지표만 보인다", async () => {
  await saveEntry({ id: "mine", name: "내 것", source: SOURCE, look: { place: null, plots: [] } });
  await saveEntry({ id: "other", name: "다른 것", source: SOURCE, look: { place: null, plots: [] } });
  const before = useLayoutStore.getState().layout;
  await open({ kind: "mine", indicatorId: "mine", configId: null, chart: null, beside: CELL });
  await press("더 보기");
  expect(screen.queryByRole("menuitem", { name: /이 차트에/ })).toBeNull();
  await press("더 보기");

  await press("불러오기");
  const menu = within(screen.getByRole("dialog", { name: "지표 불러오기" }));
  expect(menu.getAllByRole("region").map((section) => section.getAttribute("aria-label"))).toEqual(["내 지표"]);
  await act(async () => void fireEvent.click(menu.getByText("다른 것")));
  expect(target()).toEqual({ kind: "mine", indicatorId: "other", configId: null, chart: null, beside: CELL });
  expect(useLayoutStore.getState().layout).toBe(before);
});

const SURGE: Condition = { kind: "surge", period: "D", recentBars: 3, field: "volume", n: 20, times: 3 };
const SURGE_CODE = 'k = param(3, 1, 100, label="배수")\n급증 = volume >= sma(volume, 20) * k';

async function openBaseCondition() {
  vi.spyOn(screenerApi, "fetchConditionCode").mockResolvedValue({ source: SURGE_CODE, output: { from: "variable", name: "급증" } });
  useCodePanel.getState().openCode(
    { kind: "condition", indicatorId: "copy", condition: SURGE, name: "거래 급증", chart: null, beside: CELL },
    { window: CELL, screen: "screen", indicatorId: "copy", line: 0, created: false, base: { condition: SURGE, number: 2, phase: "untouched" } },
  );
  render(<CodePanel />, { wrapper });
  await editorText();
  await act(async () => {});
  return EditorView.findFromDOM(await editorText())!;
}

it("로그인하지 않은 방문자는 기본 조건의 코드를 보기만 하고 로그인하라는 안내를 받는다", async () => {
  const view = await openBaseCondition();
  expect(screen.getByRole("status").textContent).toBe("고치려면 로그인해 주세요");
  expect(screen.getByRole("button", { name: "로그인" })).toBeTruthy();
  expect(view.state.readOnly).toBe(true);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "급증 = close > open" }, userEvent: "input.type" }));
  expect(view.state.doc.toString()).toBe(SURGE_CODE);
  await press("더 보기");
  expect(screen.queryByRole("menuitem", { name: "복사본 만들기" })).toBeNull();
  expect(names()).toEqual([]);
});

it("내 지표가 100개면 코드는 보이고, 고쳐도 복사본을 못 만든 까닭을 알리고 조건은 그대로 둔다", async () => {
  cleanup();
  resetCustomIndicators();
  const full = Array.from({ length: MAX_CUSTOM_INDICATORS }, (_, index) => ({ id: `held-${index}`, name: `지표 ${index}`, source: SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 }));
  vi.spyOn(api, "fetchCustomIndicators").mockResolvedValue(full);
  const sent = vi.spyOn(api, "saveCustomIndicator");
  usePersistStore.setState({ phase: { kind: "ready" } });
  await ensureCustomIndicators();
  const view = await openBaseCondition();
  expect(screen.getByRole("status").textContent).toBe("고치면 복사본이 생기고, 이 조건식의 2번 조건만 복사본으로 바뀝니다");

  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: " and close > open" } }));

  expect((await screen.findByText(`내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있어 조건은 그대로 둡니다`)).getAttribute("role")).toBe("status");
  expect(names()).toHaveLength(MAX_CUSTOM_INDICATORS);
  expect(sent).not.toHaveBeenCalled();
});
