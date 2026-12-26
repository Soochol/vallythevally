// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import type { ChartSettingsPanelDetail } from "../../stores/selection";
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

function Harness({ inline }: { inline: boolean }) {
  const [detail, setDetail] = useState<ChartSettingsPanelDetail | null>(null);
  return (
    <IndicatorAddPanel
      cellId={firstCellId()}
      section="indicators"
      onSection={() => {}}
      inline={inline ? { detail, onDetail: setDetail, renderDetail: (open) => <section aria-label="펼친 설정">{`${open.indicatorId}:${open.field}`}</section> } : undefined}
    />
  );
}

function renderPanel(inline = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness inline={inline} />
    </QueryClientProvider>,
  );
}

const expanded = () => screen.queryByRole("region", { name: "펼친 설정" });

test("펼침이 없는 더하기 창은 켜진 줄에 숫자가 없고 하나 더 단추가 보인다", () => {
  renderPanel();
  expect(screen.queryByRole("button", { name: "RSI 14 기간" })).toBeNull();
  expect(screen.getByRole("button", { name: "RSI 하나 더" })).toBeTruthy();
});

test("켜진 줄의 이름을 누르면 지표를 끄지 않고 그 줄 아래를 펼치며 숫자를 숨기고, 다시 누르면 접는다", () => {
  renderPanel(true);
  expect(screen.queryByRole("button", { name: "RSI 하나 더" })).toBeNull();
  expect(expanded()).toBeNull();

  fireEvent.click(screen.getByRole("option", { name: "RSI" }));
  expect(expanded()?.textContent).toBe("rsi-1:null");
  expect(screen.getByRole("listbox", { name: "지표 종류" }).contains(expanded())).toBe(false);
  expect(screen.queryByRole("button", { name: "RSI 14 기간" })).toBeNull();
  expect(screen.getByRole("combobox").getAttribute("aria-controls")!.split(" ")).toHaveLength(2);
  expect(rsiCount()).toBe(1);

  fireEvent.click(screen.getByRole("option", { name: "RSI" }));
  expect(expanded()).toBeNull();
});

test("숫자 단추는 선택 항목 밖에 있고 누르면 그 값의 펼침을 연다", () => {
  renderPanel(true);
  const number = screen.getByRole("button", { name: "RSI 14 기간" });
  expect(number.closest('[role="option"]')).toBeNull();
  fireEvent.click(number);
  expect(expanded()?.textContent).toBe("rsi-1:period");
  expect(rsiCount()).toBe(1);
});

test("켜진 줄은 스위치로만 끄고, 꺼진 줄은 이름을 눌러 켠다", () => {
  const { container } = renderPanel(true);
  fireEvent.click(container.querySelector('[data-indicator-kind-row="rsi"] .ia-switch')!);
  expect(rsiCount()).toBe(0);
  expect(expanded()).toBeNull();

  fireEvent.click(screen.getByRole("option", { name: "RSI" }));
  expect(rsiCount()).toBe(1);
});

test("검색 칸에서 오른쪽 방향키는 가리키는 켜진 줄을 펼치고 Enter는 여전히 켜고 끈다", () => {
  renderPanel(true);
  const search = screen.getByRole("combobox") as HTMLInputElement;
  fireEvent.change(search, { target: { value: "rsi" } });
  fireEvent.keyDown(search, { key: "ArrowRight" });
  expect(expanded()).toBeTruthy();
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

test("내 지표는 켜고 끌 수 있고, 펼쳐서 고친 숫자와 모양은 이 차트의 설정에만 남는다", async () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  renderPanel(true);
  const row = await screen.findByRole("option", { name: "프로그램 힘" });
  expect(row.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(row);
  expect(await screen.findByText("켜면 숫자와 선 모양을 바꿀 수 있습니다.")).toBeTruthy();
  fireEvent.click(row.parentElement!.querySelector(".ia-switch")!);
  await waitFor(() => expect(mine()).toHaveLength(1));
  expect(mine()).toMatchObject([{ spec: { indicatorId: "doc", params: {}, definition: null }, style: { plots: { 힘: { color: expect.any(String) } } } }]);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "55" } });
  fireEvent.click(within(screen.getByRole("group", { name: "힘 모양" })).getByRole("button", { name: "막대" }));
  expect(mine()).toMatchObject([{ spec: { params: { n: 55 } }, style: { plots: { 힘: { view: "bar" } } } }]);
  expect(useCustomIndicators.getState().entries).toEqual([MINE]);

  fireEvent.change(screen.getByRole("textbox", { name: "기간" }), { target: { value: "999" } });
  expect(screen.getByRole("alert").textContent).toBe("2~200 사이여야 합니다.");
  expect(mine()[0]!.spec).toMatchObject({ params: { n: 55 } });

  fireEvent.click(screen.getByRole("button", { name: "처음 값으로" }));
  expect(mine()[0]!.spec).toMatchObject({ params: {} });
  fireEvent.click(row.parentElement!.querySelector(".ia-switch")!);
  await waitFor(() => expect(mine()).toEqual([]));
  useCustomIndicators.setState({ status: "loading", entries: [] });
});

test("새 지표 만들기와 코드 열기는 코드 판에 열 대상을 넘긴다", async () => {
  useCustomIndicators.setState({ status: "ready", entries: [MINE] });
  renderPanel(true);

  fireEvent.click(screen.getByRole("button", { name: "+ 새 지표 만들기" }));
  expect(useCustomIndicatorPanel.getState().target).toEqual({ kind: "new", cellId: firstCellId() });

  fireEvent.click(await screen.findByRole("option", { name: "프로그램 힘" }));
  fireEvent.click(await screen.findByRole("button", { name: "코드 열기" }));
  expect(useCustomIndicatorPanel.getState().target).toEqual({ kind: "mine", indicatorId: "doc", configId: null, cellId: firstCellId() });
  useCustomIndicators.setState({ status: "loading", entries: [] });
  useCustomIndicatorPanel.getState().close();
});