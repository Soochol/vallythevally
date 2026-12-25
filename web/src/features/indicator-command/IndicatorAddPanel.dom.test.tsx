// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import type { ChartSettingsPanelDetail } from "../../stores/selection";
import { resetDomAfterEach } from "../../test/domSetup";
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
