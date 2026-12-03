// @vitest-environment happy-dom
import { useCallback, useState } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import * as format from "../../lib/format";
import { DEFAULT_SORT } from "../../lib/screener";
import { windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { SYMBOL_DRAG_MIME, useSymbolDragStore } from "../../stores/symbolDrag";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import componentsCss from "../../styles/components.css?raw";
import { type KeyboardFocusRequest, ResultTable } from "./ResultTable";

const SCREEN: Screen = { id: "s", name: "신고가", markets: [], exclude: [], conditions: [] };
const ROWS: ScreenerRow[] = [
  { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 2.5, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
  { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: -1.5, matchedDate: "2026-11-11", latestBarDate: "2026-11-11", provisional: false },
  { symbol: "035420", name: "NAVER", close: 210_000, changeRate: 0.5, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
];

beforeEach(() => {
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  useSymbolDragStore.getState().end();
});

resetDomAfterEach();

function renderTable(options: { selected?: string | null; keyboardFocus?: KeyboardFocusRequest | null; onSelect?: (code: string) => void } = {}) {
  const onSelect = options.onSelect ?? vi.fn();
  const rendered = renderWithProviders(
    <div>
      <input aria-label="외부 검색" />
      <ResultTable
        screen={SCREEN}
        asOf="2026-11-12"
        rows={ROWS}
        selected={options.selected ?? null}
        keyboardFocus={options.keyboardFocus ?? null}
        sort={DEFAULT_SORT}
        onSort={vi.fn()}
        onSelect={onSelect}
        onOpenInCell={vi.fn()}
      />
    </div>,
  );
  return { ...rendered, onSelect };
}

test("마우스 클릭은 행을 선택하되 행 버튼에 키 포커스를 남기지 않고 기존 행 포커스도 해제한다", () => {
  const { onSelect } = renderTable({ selected: "005930" });
  const firstButton = screen.getByRole("button", { name: "삼성전자" });
  const secondButton = screen.getByRole("button", { name: "SK하이닉스" });

  firstButton.focus();
  expect(document.activeElement).toBe(firstButton);

  fireEvent.pointerDown(secondButton, { pointerType: "mouse", clientX: 40, clientY: 60, button: 0 });
  const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
  secondButton.dispatchEvent(mouseDown);
  expect(mouseDown.defaultPrevented).toBe(false);
  secondButton.focus();
  fireEvent.pointerUp(secondButton, { pointerType: "mouse", clientX: 40, clientY: 60, button: 0 });
  fireEvent.click(secondButton);

  expect(onSelect).toHaveBeenCalledWith("000660");
  expect(document.activeElement).not.toBe(firstButton);
  expect(document.activeElement).not.toBe(secondButton);
});

test("데스크톱 결과 행은 종목 드래그 payload를 설정하고 드래그 종료 시 상태를 비운다", () => {
  renderWithProviders(
    <ResultTable
      windowId={windowId("screener-1")}
      screen={SCREEN}
      asOf="2026-11-12"
      rows={ROWS}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  const row = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;
  expect(row.getAttribute("draggable")).toBe("true");
  const stored = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: "",
    setData: (type: string, value: string) => { stored.set(type, value); },
    setDragImage: vi.fn(),
  };
  fireEvent.dragStart(row, { dataTransfer });
  expect(JSON.parse(stored.get(SYMBOL_DRAG_MIME) ?? "null")).toEqual({
    code: "000660",
    name: "SK하이닉스",
    sourceWindow: windowId("screener-1"),
  });
  expect(useSymbolDragStore.getState().payload).toEqual({
    code: "000660",
    name: "SK하이닉스",
    sourceWindow: windowId("screener-1"),
  });
  fireEvent.dragEnd(row);
  expect(useSymbolDragStore.getState().payload).toBeNull();
});

test("정렬 헤더 클릭은 본문 포인터 클릭 상태를 남기지 않아 이후 키보드 활성화에서 행 포커스를 유지하고, 드래그 시작은 행 포커스를 해제한다", () => {
  renderTable({ selected: "005930" });
  const sortButton = screen.getByRole("button", { name: "종목 순으로 정렬" });
  const secondButton = screen.getByRole("button", { name: "SK하이닉스" });
  const secondRow = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;

  fireEvent.pointerDown(sortButton, { pointerType: "mouse", clientX: 10, clientY: 10, button: 0 });
  fireEvent.click(sortButton, { detail: 1 });

  secondButton.focus();
  expect(document.activeElement).toBe(secondButton);
  fireEvent.click(secondButton, { detail: 0 });
  expect(document.activeElement).toBe(secondButton);

  const dataTransfer = { effectAllowed: "", setData: vi.fn(), setDragImage: vi.fn() };
  fireEvent.dragStart(secondRow, { dataTransfer });
  expect(document.activeElement).not.toBe(secondButton);
  fireEvent.dragEnd(secondRow);
});

test("마우스 포인터 이동은 행 버튼의 키 포커스를 해제하되 같은 좌표 이동과 외부 입력 초점은 유지한다", () => {
  renderTable({ selected: "005930" });
  const table = screen.getByRole("table", { name: "신고가 결과" });
  const firstButton = screen.getByRole("button", { name: "삼성전자" });
  const externalInput = screen.getByRole("textbox", { name: "외부 검색" });

  fireEvent.pointerDown(firstButton, { pointerType: "mouse", clientX: 20, clientY: 30, button: 0 });
  firstButton.focus();
  expect(document.activeElement).toBe(firstButton);

  fireEvent.pointerMove(table, { pointerType: "mouse", clientX: 20, clientY: 30 });
  expect(document.activeElement).toBe(firstButton);

  fireEvent.pointerMove(table, { pointerType: "mouse", clientX: 28, clientY: 50 });
  expect(document.activeElement).not.toBe(firstButton);

  externalInput.focus();
  fireEvent.pointerMove(table, { pointerType: "mouse", clientX: 36, clientY: 70 });
  expect(document.activeElement).toBe(externalInput);
});

test("키보드 이동 요청은 해당 행 버튼으로 초점을 옮기고 마우스 우클릭은 행 버튼에 초점을 주지 않는다", () => {
  const onSelect = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState<string | null>("005930");
    const [keyboardFocus, setKeyboardFocus] = useState<KeyboardFocusRequest | null>(null);
    return (
      <div>
        <button
          type="button"
          onClick={() => {
            setSelected("000660");
            setKeyboardFocus((prev) => ({ code: "000660", seq: (prev?.seq ?? 0) + 1 }));
          }}
        >
          키보드 이동
        </button>
        <ResultTable
          screen={SCREEN}
          asOf="2026-11-12"
          rows={ROWS}
          selected={selected}
          keyboardFocus={keyboardFocus}
          sort={DEFAULT_SORT}
          onSort={vi.fn()}
          onSelect={onSelect}
          onOpenInCell={vi.fn()}
        />
      </div>
    );
  }
  renderWithProviders(<Harness />);
  const secondButton = screen.getByRole("button", { name: "SK하이닉스" });

  fireEvent.click(screen.getByRole("button", { name: "키보드 이동" }));
  expect(document.activeElement).toBe(secondButton);

  fireEvent.contextMenu(secondButton, { clientX: 50, clientY: 80 });
  expect(document.activeElement).not.toBe(secondButton);
});

test("고른 줄은 data-active를 가져 흐린 글자를 --text-2로 올리는 규칙이 적용된다", () => {
  renderWithProviders(
    <ResultTable
      screen={SCREEN}
      asOf="2026-11-12"
      rows={[
        { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: null, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
        { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: null, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
      ]}
      selected="005930"
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  const activeRow = document.querySelector('tr[data-code="005930"]')!;
  const otherRow = document.querySelector('tr[data-code="000660"]')!;
  expect(activeRow.hasAttribute("data-active")).toBe(true);
  expect(otherRow.hasAttribute("data-active")).toBe(false);
  expect(activeRow.querySelector(".text-text-3")).toBeTruthy();
  expect(componentsCss).toMatch(/\[data-active\]\s+\.text-text-3[^{]*\{\s*color\s*:\s*var\(--text-2\)\s*;?\s*\}/);
});

test("프로그램·고래 순매수 큰 값은 조·억 축약 표기로 그리고 원래 백만 단위는 title에 남긴다", () => {
  const microScreen: Screen = {
    ...SCREEN,
    conditions: [
      { kind: "program_net_buy", days: 1, minMillionWon: 100, maxMillionWon: null },
      { kind: "whale_net_buy", days: 1, minMillionWon: null, maxMillionWon: null },
    ],
  };
  renderWithProviders(
    <ResultTable
      screen={microScreen}
      asOf="2026-11-12"
      rows={[
        {
          symbol: "005930",
          name: "삼성전자",
          close: 70_000,
          changeRate: 2.5,
          matchedDate: "2026-11-12",
          latestBarDate: "2026-11-12",
          provisional: false,
          programNetMillionWon: 1_234_567,
          whaleNetMillionWon: -34_500,
        },
      ]}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  const programCell = screen.getByTitle("+1,234,567백만");
  const whaleCell = screen.getByTitle("−34,500백만");
  expect(programCell.textContent).toBe("+1.2조");
  expect(whaleCell.textContent).toBe("−345억");
});

test("일반 조건식은 미시 값이 있어도 미시 열을 자동 표시하지 않고 수동 선택 시 숫자를 바로 보여 준다", () => {
  const rowsWithMicro: ScreenerRow[] = [
    {
      symbol: "005930",
      name: "삼성전자",
      close: 70_000,
      changeRate: 2.5,
      matchedDate: "2026-11-12",
      latestBarDate: "2026-11-12",
      provisional: false,
      programNetMillionWon: 1_200,
      whaleNetMillionWon: 500,
      viCount: 1,
    },
  ];
  const { rerender } = renderWithProviders(
    <ResultTable
      screen={SCREEN}
      asOf="2026-11-12"
      rows={rowsWithMicro}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  expect(screen.queryByRole("columnheader", { name: "프로그램" })).toBeNull();
  expect(screen.queryByTitle("+1,200백만")).toBeNull();

  rerender(
    <ResultTable
      screen={SCREEN}
      asOf="2026-11-12"
      rows={rowsWithMicro}
      selected={null}
      fittedExtra={["programNetMillionWon"]}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  expect(screen.getByRole("columnheader", { name: "프로그램" })).toBeTruthy();
  expect(screen.getByTitle("+1,200백만").textContent).toBe("+12.0억");
});

test("결과 500줄을 가상화하고 부모 상태 폴링·차트 셀 변경 뒤 결과 줄 렌더 횟수가 0이다", () => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const fiveHundred: ScreenerRow[] = Array.from({ length: 500 }, (_, i) => ({
    symbol: String(200_000 + i),
    name: `종목${i}`,
    close: 10_000 + i * 10,
    changeRate: (i % 5) - 2,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
  }));
  const priceSpy = vi.spyOn(format, "formatPrice");

  function Parent() {
    const [statusTick, setStatusTick] = useState(0);
    const onSort = useCallback(() => {}, []);
    const onSelect = useCallback(() => {}, []);
    const onOpenInCell = useCallback(() => {}, []);
    return (
      <div>
        <button type="button" onClick={() => setStatusTick((n) => n + 1)}>
          상태 갱신 {statusTick}
        </button>
        <ResultTable
          screen={SCREEN}
          asOf="2026-11-12"
          rows={fiveHundred}
          selected={null}
          sort={DEFAULT_SORT}
          onSort={onSort}
          onSelect={onSelect}
          onOpenInCell={onOpenInCell}
        />
      </div>
    );
  }

  try {
    renderWithProviders(<Parent />);
    const renderedRows = document.querySelectorAll("tbody tr[data-code]").length;
    expect(renderedRows).toBeGreaterThan(0);
    expect(renderedRows).toBeLessThan(60);
    expect(priceSpy).toHaveBeenCalledTimes(renderedRows);

    priceSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /^상태 갱신/ }));
    act(() => {
      useLayoutStore.getState().setSymbol(windowId("cell-0"), { code: "000660" });
    });
    expect(priceSpy).toHaveBeenCalledTimes(0);
  } finally {
    priceSpy.mockRestore();
  }
});

test("전년도 60분봉 기준 봉 시각은 충분한 열 폭과 말줄임·툴팁으로 넘침을 막는다", () => {
  const minuteScreen: Screen = {
    id: "m60",
    name: "60분봉 신고가",
    markets: [],
    exclude: [],
    conditions: [{ kind: "new_high", period: "60m", recentBars: 1, field: "high", n: 60 }],
  };
  const prevYearAt = Date.parse("2025-11-06T15:30:00+09:00") / 1000;
  renderWithProviders(
    <ResultTable
      screen={minuteScreen}
      asOf="2026-02-10"
      rows={[
        {
          symbol: "005930",
          name: "삼성전자",
          close: 70_000,
          changeRate: 1.2,
          matchedDate: "2025-11-06",
          matchedAt: prevYearAt,
          latestBarDate: "2026-02-10",
          provisional: false,
        },
      ]}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );
  const cols = document.querySelectorAll("colgroup col");
  const lastCol = cols[cols.length - 1] as HTMLElement;
  expect(parseInt(lastCol.style.width, 10)).toBeGreaterThanOrEqual(120);
  const cell = screen.getByTitle("2025/11/06 15:30");
  expect(cell.textContent).toBe("2025/11/06 15:30");
  expect(cell.className).toContain("truncate");
});
