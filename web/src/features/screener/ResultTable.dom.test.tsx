// @vitest-environment happy-dom
import { useCallback, useRef, useState } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useServerModeStore } from "../../api/serverMode";
import type { QuoteEvent, WatchRoute } from "../../feed/marketSocket";
import type { QuoteTier } from "../../feed/protocol";
import * as format from "../../lib/format";
import { DEFAULT_SORT, type ResultSort } from "../../lib/screener";
import { windowId } from "../../layout/kinds";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket, quoteBook } from "../../stores/realtime";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { useSelectionStore } from "../../stores/selection";
import { SYMBOL_DRAG_MIME, useSymbolDragStore } from "../../stores/symbolDrag";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import componentsCss from "../../styles/components.css?raw";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { PHONE_VIRTUAL_MAX_ROWS } from "../phone-ui/types";
import { PhoneResultTable } from "./PhoneResultTable";
import { type KeyboardFocusRequest, ResultTable } from "./ResultTable";
import { useResultDiff } from "./resultDiff";
import { screenerLeaseCoordinator } from "./screenerLease";

const SCREEN: Screen = { id: "s", name: "신고가", markets: [], exclude: [], conditions: [] };
const ROWS: ScreenerRow[] = [
  { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 2.5, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
  { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: -1.5, matchedDate: "2026-11-11", latestBarDate: "2026-11-11", provisional: false },
  { symbol: "035420", name: "NAVER", close: 210_000, changeRate: 0.5, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    if (String(input).startsWith("/api/quotes")) return Response.json([]);
    return Response.json({});
  }));
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useRelayLimitsStore.setState({ reasons: {} });
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null });
  useSymbolDragStore.getState().end();
});

afterEach(() => {
  screenerLeaseCoordinator.reset();
  marketSocket.routeWatch(null);
  quoteBook.clear();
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

test("신규 진입 종목은 기본 정렬에서 최신 진입순으로 맨 위에 배지·강조와 함께 뜨고 열 헤더 정렬을 고르면 그 순서를 따르며 배지를 유지한다", () => {
  const batch0: ScreenerRow[] = [
    { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 5.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
    { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: 3.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
  ];
  const batch1: ScreenerRow[] = [
    ...batch0,
    { symbol: "035720", name: "카카오", close: 45_000, changeRate: 1.0, matchedDate: "2026-11-10", latestBarDate: "2026-11-12", provisional: false },
  ];
  const batch2: ScreenerRow[] = [
    ...batch1,
    { symbol: "005380", name: "현대차", close: 240_000, changeRate: -0.5, matchedDate: "2026-11-09", latestBarDate: "2026-11-12", provisional: false },
  ];
  const batches = [batch0, batch1, batch2];

  function LiveHarness() {
    const [step, setStep] = useState(0);
    const [sort, setSort] = useState<ResultSort>(DEFAULT_SORT);
    const diff = useResultDiff({
      scopeKey: SCREEN.id,
      rows: batches[step]!,
      sort,
      screenId: SCREEN.id,
      screenName: SCREEN.name,
    });
    return (
      <div>
        <button type="button" onClick={() => setStep((n) => n + 1)}>다음 갱신</button>
        <ResultTable
          screen={SCREEN}
          asOf="2026-11-12"
          rows={diff.rows}
          selected={null}
          sort={sort}
          diff={diff}
          onPurgeExited={diff.purgeExited}
          onSort={setSort}
          onSelect={vi.fn()}
          onOpenInCell={vi.fn()}
        />
      </div>
    );
  }

  renderWithProviders(<LiveHarness />);
  const codes = () => [...document.querySelectorAll<HTMLTableRowElement>("tbody tr[data-code]")].map((tr) => tr.dataset.code);

  expect(document.querySelectorAll("[data-new-badge]")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  expect(codes()).toEqual(["035720", "000660", "005930"]);
  const kakaoRow = document.querySelector<HTMLTableRowElement>('tr[data-code="035720"]')!;
  expect(kakaoRow.dataset.diff).toBe("entered");
  expect(kakaoRow.querySelector("[data-new-badge]")?.textContent).toBe("신규");
  expect(screen.getByRole("status").textContent).toBe("신규 진입 1종목 · 카카오");

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  expect(codes()).toEqual(["005380", "035720", "000660", "005930"]);
  expect(document.querySelectorAll('tr[data-diff="entered"]')).toHaveLength(2);

  fireEvent.click(screen.getByRole("button", { name: "등락률 순으로 정렬" }));
  expect(codes()).toEqual(["005930", "000660", "035720", "005380"]);
  expect(document.querySelector('tr[data-code="005380"]')?.getAttribute("data-diff")).toBe("entered");
  expect(document.querySelector('tr[data-code="035720"]')?.getAttribute("data-diff")).toBe("entered");
  expect(document.querySelectorAll("[data-new-badge]")).toHaveLength(2);
});

test("이탈 종목은 표 안에 어둡게 남고 재부합 시 복귀하며 이탈 제외 뒤 재부합하면 신규 진입으로 맨 위에 올라온다", () => {
  const a: ScreenerRow = { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 2.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false };
  const b: ScreenerRow = { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: 1.0, matchedDate: "2026-11-11", latestBarDate: "2026-11-12", provisional: false };
  const batches: ScreenerRow[][] = [
    [a, b],
    [a],
    [a, { ...b, close: 184_000, changeRate: 3.0 }],
    [a],
    [a, { ...b, close: 185_000, changeRate: 3.5 }],
  ];

  function ExitedHarness() {
    const [step, setStep] = useState(0);
    const diff = useResultDiff({ scopeKey: SCREEN.id, rows: batches[step]!, sort: DEFAULT_SORT });
    return (
      <div>
        <button type="button" onClick={() => setStep((n) => n + 1)}>다음 갱신</button>
        <ResultTable
          screen={SCREEN}
          asOf="2026-11-12"
          rows={diff.rows}
          selected="000660"
          sort={DEFAULT_SORT}
          diff={diff}
          onPurgeExited={diff.purgeExited}
          onSort={vi.fn()}
          onSelect={vi.fn()}
          onOpenInCell={vi.fn()}
        />
      </div>
    );
  }

  renderWithProviders(<ExitedHarness />);
  const codes = () => [...document.querySelectorAll<HTMLTableRowElement>("tbody tr[data-code]")].map((tr) => tr.dataset.code);

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  expect(codes()).toEqual(["005930", "000660"]);
  const exitedRow = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;
  expect(exitedRow.dataset.diff).toBe("exited");
  expect(exitedRow.className).toContain("scr-row-exited");
  expect(exitedRow.hasAttribute("data-active")).toBe(true);
  expect(screen.getByText("이탈 1종목")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  const returnedRow = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;
  expect(returnedRow.dataset.diff).toBeUndefined();
  expect(returnedRow.querySelector("[data-new-badge]")).toBeNull();
  expect(document.querySelector("[data-exited-bar]")).toBeNull();
  const flashCells = returnedRow.querySelectorAll<HTMLTableCellElement>("td[data-flash]");
  expect([...flashCells].map((cell) => cell.dataset.flash)).toEqual(["up", "up"]);

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  expect(document.querySelector('tr[data-code="000660"]')?.getAttribute("data-diff")).toBe("exited");
  fireEvent.click(screen.getByRole("button", { name: "이탈 제외" }));
  expect(codes()).toEqual(["005930"]);
  expect(document.querySelector("[data-exited-bar]")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "다음 갱신" }));
  expect(codes()).toEqual(["000660", "005930"]);
  const reEnteredRow = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;
  expect(reEnteredRow.dataset.diff).toBe("entered");
  expect(reEnteredRow.querySelector("[data-new-badge]")?.textContent).toBe("신규");
});

test("갱신 중 위쪽에 새 행이 들어와도 선택·키보드 포커스를 종목 코드 기준으로 유지하고 스크롤 위치를 고정한다", () => {
  const baseRows: ScreenerRow[] = Array.from({ length: 40 }, (_, i) => ({
    symbol: String(100_000 + i),
    name: `종목${i}`,
    close: 10_000 + i * 100,
    changeRate: 1.0,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
  }));
  const prependedRows: ScreenerRow[] = [
    { symbol: "999001", name: "신규1", close: 20_000, changeRate: 5.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
    { symbol: "999002", name: "신규2", close: 21_000, changeRate: 4.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
    { symbol: "999003", name: "신규3", close: 22_000, changeRate: 3.0, matchedDate: "2026-11-12", latestBarDate: "2026-11-12", provisional: false },
    ...baseRows,
  ];

  function AnchorHarness() {
    const scrollerRef = useRef<HTMLDivElement>(null);
    const [rows, setRows] = useState<readonly ScreenerRow[]>(baseRows);
    return (
      <div>
        <button type="button" onClick={() => setRows(prependedRows)}>신규 3건 삽입</button>
        <div ref={scrollerRef} data-screener-scroll style={{ height: 320, overflowY: "auto" }}>
          <ResultTable
            screen={SCREEN}
            asOf="2026-11-12"
            rows={rows}
            selected="100010"
            scrollerRef={scrollerRef}
            sort={DEFAULT_SORT}
            onSort={vi.fn()}
            onSelect={vi.fn()}
            onOpenInCell={vi.fn()}
          />
        </div>
      </div>
    );
  }

  renderWithProviders(<AnchorHarness />);
  const scroller = document.querySelector<HTMLDivElement>("[data-screener-scroll]")!;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 320 });
  scroller.scrollTop = 325;
  fireEvent.scroll(scroller);

  const focusedButton = document.querySelector<HTMLButtonElement>('tr[data-code="100010"] button[data-result-row]')!;
  focusedButton.focus();
  expect(document.activeElement).toBe(focusedButton);

  fireEvent.click(screen.getByRole("button", { name: "신규 3건 삽입" }));

  const rowHeight = 26;
  expect(scroller.scrollTop).toBe(325 + 3 * rowHeight);
  const keptRow = document.querySelector<HTMLTableRowElement>('tr[data-code="100010"]')!;
  expect(keptRow.hasAttribute("data-active")).toBe(true);
  expect(document.activeElement).toBe(keptRow.querySelector("button[data-result-row]"));
});

test("PhoneResultTable은 행 축소 시 viewport.top을 클램프하고 60→2→60 직접 복귀와 ResizeObserver 재측정을 유지한다", () => {
  const manyRows: ScreenerRow[] = Array.from({ length: 60 }, (_, index) => ({
    symbol: String(200_000 + index),
    name: `종목 ${index + 1}`,
    close: 50_000 + index * 100,
    changeRate: index < 2 ? 2.5 : -1.0,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
  }));
  const observed: Element[] = [];
  const callbacks: ResizeObserverCallback[] = [];
  const disconnected = vi.fn();
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class TrackingResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      callbacks.push(callback);
    }
    observe(target: Element) {
      observed.push(target);
    }
    unobserve() {}
    disconnect() {
      disconnected();
    }
  }
  globalThis.ResizeObserver = TrackingResizeObserver as unknown as typeof ResizeObserver;
  const previousDensity = usePhoneShellStore.getState().density;

  try {
    usePhoneShellStore.setState({ density: "compact" });

    function PhoneTableHarness() {
      const [currentRows, setCurrentRows] = useState<readonly ScreenerRow[]>(manyRows);
      return (
        <div>
          <button type="button" onClick={() => setCurrentRows(manyRows.slice(0, 2))}>2행으로 축소</button>
          <button type="button" onClick={() => setCurrentRows([])}>0행으로 비우기</button>
          <button type="button" onClick={() => setCurrentRows(manyRows)}>60행 복원</button>
          <PhoneResultTable
            screen={SCREEN}
            asOf="2026-11-12"
            rows={currentRows}
            selected={null}
            sort={DEFAULT_SORT}
            onSort={vi.fn()}
            onSelect={vi.fn()}
          />
        </div>
      );
    }

    renderWithProviders(<PhoneTableHarness />);

    const firstWrap = document.querySelector<HTMLDivElement>(".phone-table-wrap")!;
    Object.defineProperty(firstWrap, "clientHeight", { configurable: true, value: 400 });
    firstWrap.scrollTop = 2400;
    fireEvent.scroll(firstWrap);
    expect(document.querySelector('tr[data-row="200055"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "2행으로 축소" }));
    expect(document.querySelectorAll("tr[data-row]")).toHaveLength(2);
    expect(document.querySelector('tr[data-row="200000"]')).not.toBeNull();
    expect(document.querySelector('tr[data-row="200001"]')).not.toBeNull();
    expect(document.querySelector<HTMLDivElement>(".phone-table-wrap")).toBe(firstWrap);

    fireEvent.click(screen.getByRole("button", { name: "60행 복원" }));
    expect(document.querySelector('tr[data-row="200000"]')).not.toBeNull();
    firstWrap.scrollTop = 2000;
    fireEvent.scroll(firstWrap);
    expect(document.querySelector('tr[data-row="200045"]')).not.toBeNull();

    Object.defineProperty(firstWrap, "clientHeight", { configurable: true, value: 924 });
    firstWrap.scrollTop = 44 * 10;
    act(() => {
      callbacks.at(-1)?.([], {} as ResizeObserver);
    });
    expect(document.querySelectorAll("tr[data-row]").length).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(document.querySelector('tr[data-row="200030"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "0행으로 비우기" }));
    expect(document.querySelector(".phone-table-wrap")).toBeNull();
    expect(disconnected).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "60행 복원" }));
    const remountedWrap = document.querySelector<HTMLDivElement>(".phone-table-wrap")!;
    expect(remountedWrap).not.toBe(firstWrap);
    expect(observed.at(-1)).toBe(remountedWrap);

    Object.defineProperty(remountedWrap, "clientHeight", { configurable: true, value: 400 });
    remountedWrap.scrollTop = 2000;
    fireEvent.scroll(remountedWrap);
    expect(document.querySelector('tr[data-row="200045"]')).not.toBeNull();
  } finally {
    usePhoneShellStore.setState({ density: previousDensity });
    globalThis.ResizeObserver = OriginalResizeObserver;
  }
});

test("보이는 조건식 행을 screener tier로 lease하고 실시간 시세 수신 시 가격과 등락률을 즉시 갱신한다", async () => {
  const watched: { symbols: readonly SymbolCode[]; tiers: ReadonlyMap<SymbolCode, QuoteTier> | undefined }[] = [];
  let emitQuote: ((event: QuoteEvent) => void) | null = null;
  const route: WatchRoute = {
    watch(symbols, _venue, emit, tiers) {
      watched.push({ symbols, tiers });
      emitQuote = emit;
    },
    stop() {},
  };
  marketSocket.routeWatch(route);

  renderWithProviders(
    <ResultTable
      screen={SCREEN}
      asOf="2026-11-12"
      collectionCompletedAt={1_795_000_000}
      rows={ROWS}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );

  await act(async () => {
    await Promise.resolve();
  });

  expect(watched.length).toBeGreaterThanOrEqual(1);
  const latest = watched.at(-1)!;
  expect(latest.symbols).toEqual(["005930", "000660", "035420"]);
  expect(latest.tiers?.get("005930")).toBe("screener");
  expect(latest.tiers?.get("000660")).toBe("screener");
  expect(latest.tiers?.get("035420")).toBe("screener");

  const samsungRow = document.querySelector<HTMLTableRowElement>('tr[data-code="005930"]')!;
  expect(samsungRow.textContent).toContain("70,000");

  act(() => {
    emitQuote?.({
      type: "quotes",
      venue: "combined",
      quotes: [
        {
          symbol: "005930",
          price: 73_500,
          change: 3_500,
          changeRate: 5.0,
          volume: 120_000,
          t: 1_795_000_010,
          source: "realtime",
          venue: "combined",
        },
      ],
    });
  });

  expect(samsungRow.textContent).toContain("73,500");
  expect(samsungRow.textContent).toContain("+5.00%");
});

test("공개 모드에서 자리 제한된 조건식 행은 기존 값을 유지하고 키 사용자는 실시간 자리 없음, 키 없는 사용자는 실시간 아님 배지를 보인다", async () => {
  let emitQuote: ((event: QuoteEvent) => void) | null = null;
  const route: WatchRoute = {
    watch(_symbols, _venue, emit) {
      emitQuote = emit;
    },
    stop() {},
  };
  marketSocket.routeWatch(route);
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([{ id: "k1", broker: "kiwoom", alias: "키움" }]);
  useKeyPresenceStore.getState().receiveEvent({ type: "key", key: "k1", view: { type: "ready" } });

  renderWithProviders(
    <ResultTable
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

  await act(async () => {
    await Promise.resolve();
  });

  act(() => {
    emitQuote?.({ type: "watch_limited", symbols: ["000660"] });
  });

  const limitedRow = document.querySelector<HTMLTableRowElement>('tr[data-code="000660"]')!;
  const okRow = document.querySelector<HTMLTableRowElement>('tr[data-code="005930"]')!;
  expect(limitedRow.textContent).toContain("180,000");
  expect(within(limitedRow).getByTestId("not-realtime-badge").textContent).toBe("실시간 자리 없음");
  expect(within(okRow).queryByTestId("not-realtime-badge")).toBeNull();

  act(() => {
    useKeyPresenceStore.getState().setEngine("off");
  });

  expect(within(limitedRow).getByTestId("not-realtime-badge").textContent).toBe("실시간 아님");
  expect(limitedRow.textContent).toContain("180,000");
});

test("오래된 stale 실시간 캐시는 최신 조건식 스냅샷을 덮어쓰지 않고 이후 실시간 틱만 반영한다", async () => {
  let emitQuote: ((event: QuoteEvent) => void) | null = null;
  const route: WatchRoute = {
    watch(_symbols, _venue, emit) {
      emitQuote = emit;
    },
    stop() {},
  };
  marketSocket.routeWatch(route);

  const releasePrior = quoteBook.lease(["005930"]);
  await act(async () => {
    await Promise.resolve();
  });
  act(() => {
    emitQuote?.({
      type: "quotes",
      venue: "combined",
      quotes: [
        {
          symbol: "005930",
          price: 65_000,
          change: -1_500,
          changeRate: -2.0,
          volume: 50_000,
          t: 1_794_999_900,
          source: "realtime",
          venue: "combined",
        },
      ],
    });
  });
  releasePrior();
  await act(async () => {
    await Promise.resolve();
  });
  expect(quoteBook.get("005930").stale).toBe(true);
  expect(quoteBook.get("005930").quote?.price).toBe(65_000);

  renderWithProviders(
    <ResultTable
      screen={SCREEN}
      asOf="2026-11-12"
      collectionCompletedAt={1_795_000_000}
      rows={ROWS}
      selected={null}
      sort={DEFAULT_SORT}
      onSort={vi.fn()}
      onSelect={vi.fn()}
      onOpenInCell={vi.fn()}
    />,
  );

  await act(async () => {
    await Promise.resolve();
  });

  const samsungRow = document.querySelector<HTMLTableRowElement>('tr[data-code="005930"]')!;
  expect(samsungRow.textContent).toContain("70,000");
  expect(samsungRow.textContent).toContain("+2.50%");
  expect(samsungRow.textContent).not.toContain("65,000");

  act(() => {
    emitQuote?.({
      type: "quotes",
      venue: "combined",
      quotes: [
        {
          symbol: "005930",
          price: 68_000,
          change: -500,
          changeRate: -0.7,
          volume: 80_000,
          t: 1_794_999_990,
          source: "realtime",
          venue: "combined",
        },
      ],
    });
  });
  expect(samsungRow.textContent).toContain("70,000");
  expect(samsungRow.textContent).not.toContain("68,000");

  act(() => {
    emitQuote?.({
      type: "quotes",
      venue: "combined",
      quotes: [
        {
          symbol: "005930",
          price: 72_500,
          change: 2_500,
          changeRate: 3.57,
          volume: 140_000,
          t: 1_795_000_005,
          source: "realtime",
          venue: "combined",
        },
      ],
    });
  });
  expect(samsungRow.textContent).toContain("72,500");
  expect(samsungRow.textContent).toContain("+3.57%");
});
