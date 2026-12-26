// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { resetDomAfterEach } from "../../test/domSetup";
import type { LibraryEntry } from "../../stores/customIndicators";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { IndicatorAddPanel } from "./IndicatorAddPanel";

vi.mock("../../chart/indicators/validate", () => ({
  loadValidator: () => Promise.resolve(() => ({ ok: true as const })),
}));

vi.mock("../../api/queries", () => ({
  useSymbolInfo: () => ({ data: { code: "005930", name: "삼성전자", market: "KOSPI" } }),
  useSymbolInfos: () => [],
  useSymbolSearch: () => ({ data: undefined, isFetching: false, isError: false, refetch: vi.fn() }),
}));

const firstCellId = () => chartWindows(DEFAULT_LAYOUT)[0]!.id;
const rsiCount = () =>
  chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.filter((i) => i.spec.kind === "rsi").length;

beforeEach(() => {
  const layout = structuredClone(DEFAULT_LAYOUT);
  const cell = chartWindows(layout)[0]!;
  cell.chartSettings.indicators = [
    { id: "rsi-1", spec: { kind: "rsi", period: 14, signal: null }, panel: "p1", visible: true, style: { colors: ["ind-1"], width: 1 } },
  ];
  cell.chartSettings.panels = [{ id: "p1", stretch: 1 }];
  useLayoutStore.getState().load(layout);
});

resetDomAfterEach();

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IndicatorAddPanel cellId={firstCellId()} section="indicators" onSection={() => {}} />
    </QueryClientProvider>,
  );
}

test("더하기 창의 켜진 줄은 숫자 없이 하나 더 단추를 보이고, 줄을 누르면 끄고 다시 누르면 되살린다", () => {
  renderPanel();
  expect(screen.queryByRole("button", { name: "RSI 14 기간" })).toBeNull();
  expect(screen.getByRole("button", { name: "RSI 하나 더" })).toBeTruthy();

  fireEvent.click(screen.getByRole("option", { name: "RSI" }));
  expect(rsiCount()).toBe(0);
  fireEvent.click(screen.getByRole("option", { name: "RSI" }));
  expect(rsiCount()).toBe(1);
});

const SPAN = { line: 1, col: 1, endLine: 1, endCol: 1 };
const MINE: LibraryEntry = {
  id: "doc",
  name: "프로그램 힘",
  source: "",
  look: { plots: [], place: null },
  revision: 1,
  definition: {
    name: "프로그램 힘",
    source: "",
    params: [{ id: 0, name: "n", label: "기간", value: 20, low: 2, high: 200, step: null, at: SPAN }],
    plots: [{ label: "힘", shift: 0, ownScale: false, scale: "other", tone: "none", view: "line", colored: false, at: SPAN }],
    marks: [],
    fills: [],
    series: ["close"],
    frames: [],
    place: "own",
    cloud: null,
  },
};
const mine = () => chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.indicators.filter((i) => i.spec.kind === "custom");

test("내 지표는 켜고 끌 수 있고 저장한 지표 문서는 그대로다", async () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  renderPanel();
  const row = await screen.findByRole("option", { name: "프로그램 힘" });
  expect(row.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(row);
  await waitFor(() => expect(mine()).toHaveLength(1));
  expect(mine()).toMatchObject([{ spec: { indicatorId: "doc", params: {}, definition: null }, style: { plots: { 힘: { color: expect.any(String) } } } }]);
  expect(useCustomIndicators.getState().entries).toEqual([MINE]);

  fireEvent.click(screen.getByRole("option", { name: "프로그램 힘" }));
  await waitFor(() => expect(mine()).toEqual([]));
  useCustomIndicators.setState({ status: "loading", entries: [] });
});

test("새 지표 만들기는 코드 판에 열 대상을 넘긴다", () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  renderPanel();

  fireEvent.click(screen.getByRole("button", { name: "+ 새 지표 만들기" }));
  expect(useCustomIndicatorPanel.getState().target).toEqual({ kind: "new", cellId: firstCellId() });
  useCustomIndicators.setState({ status: "loading", entries: [] });
  useCustomIndicatorPanel.getState().close();
});
