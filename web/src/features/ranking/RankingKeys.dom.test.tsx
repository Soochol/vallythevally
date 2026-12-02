// @vitest-environment happy-dom
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { act, fireEvent } from "@testing-library/react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "../../api/generated/MarketSourceStatus";
import type { RankingPage } from "../../api/generated/RankingPage";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId, type WindowId } from "../../layout/kinds";
import { activeListWindow, resetActiveWindow, touchWindow } from "../../stores/activeWindow";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { DEFAULT_LAYOUT, chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { LIST_REPEAT_COMMIT_MS } from "../list/listKeys";
import { handleResultKey } from "../screener/ScreenerPanel";
import { RankingTable } from "./RankingTable";
import { RankingWindow, UNLISTED_NOTICE } from "./RankingWindow";
import { createRankingActiveRowStore, type RankingActiveRowStore, useRankingKeys } from "./rankingKeys";

const makeRow = (rank: number, code: SymbolCode, name: string, listed = true): RankingRow => ({
  rank,
  code,
  name,
  listed,
  price: 70_000,
  changeRate: 1.5,
  figures: { kind: "tradeAmount", tradeAmount: 100_000_000_000, volume: 1_000_000, placesGained: 0 },
});

const makeLinkStatus = (state: KiwoomLinkStatus["state"]): KiwoomLinkStatus => ({
  environment: "real",
  keySource: "file",
  appKeyTail: "1234",
  credentialId: "cred-1",
  state,
  problem: null,
  message: state === "connected" ? "연결됨" : "끊김",
  retryAt: null,
  needsAcknowledgement: false,
  step: null,
  tokenExpiresAt: null,
  realtimeRegistered: null,
  symbolCount: null,
  registeredIp: null,
  atStart: null,
});

const makeKisSourceWithoutTradeAmount = (): MarketSourceStatus => ({
  broker: "kis",
  keyId: "kis-1",
  alias: "한투",
  state: "connected",
  problem: null,
  step: null,
  retryAt: null,
  features: ["quotes"],
  feedBroker: {
    broker: "kis",
    rankingKinds: ["tradeVolume"],
    rankingChoices: [],
    overviewFeatures: [],
  },
});

const makeRankingPage = (rows: readonly RankingRow[]): RankingPage => ({
  rows: [...rows],
  pages: 1,
  end: true,
  limited: false,
  hidden: 0,
  fetchedAt: 1_762_650_000,
  source: "kiwoom",
});

const SCREENER_ROWS: readonly ScreenerRow[] = [
  { symbol: "005930", name: "삼성전자", close: 70_000, changeRate: 1.5, matchedDate: "2026-12-01", latestBarDate: "2026-12-01", provisional: false },
  { symbol: "000660", name: "SK하이닉스", close: 180_000, changeRate: 2.0, matchedDate: "2026-12-01", latestBarDate: "2026-12-01", provisional: false },
];

function RankingKeysHarness({
  enabled,
  sender,
  rows,
  activeRow,
  resetKey,
  inert = false,
}: {
  enabled: boolean;
  sender: WindowId;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
  resetKey: string;
  inert?: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => activeRow.connect(), [activeRow]);
  useRankingKeys({
    enabled,
    sender,
    rows,
    scroller,
    activeRow,
    resetKey,
    unlistedNotice: UNLISTED_NOTICE,
  });
  return (
    <div inert={inert}>
      <div ref={scroller}>
        <table>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code} tabIndex={-1} data-code={row.code}>
                <td>{row.name}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RankingTableKeysHarness({
  sender,
  rows,
  activeRow,
}: {
  sender: WindowId;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
}) {
  const queryClient = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const ranking = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === sender);
    return win?.kind === "ranking" ? win.ranking : null;
  });
  useLayoutEffect(() => activeRow.connect(), [activeRow]);
  useRankingKeys({
    enabled: true,
    sender,
    rows,
    scroller,
    activeRow,
    resetKey: "tradeAmount",
    unlistedNotice: UNLISTED_NOTICE,
  });
  const choose = useCallback((row: RankingRow) => {
    activeRow.commit(queryClient, row, UNLISTED_NOTICE);
  }, [queryClient, activeRow]);
  const openInCell = useCallback((row: RankingRow) => {
    activeRow.openInCell(queryClient, row, UNLISTED_NOTICE);
  }, [queryClient, activeRow]);
  if (ranking === null) return null;
  return (
    <RankingTable
      ranking={ranking}
      rows={rows}
      activeRow={activeRow}
      onChoose={choose}
      onOpenInCell={openInCell}
      onNearEnd={() => {}}
      scroller={scroller}
    />
  );
}

function setupLinkedRanking() {
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setLink(cell, "a", cell);
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const ranking = useLayoutStore.getState().openWindow("ranking", undefined, { link: "a" })!;
  useSelectionStore.setState({ activeCell: cell, toast: null, toasts: [], dialog: null });
  return { cell, ranking };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetActiveWindow();
  useKiwoomLinkStore.setState({
    status: null,
    kiwoom: null,
    source: null,
    pushes: 0,
    sourcePushes: 0,
    sourceRevision: 0,
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetActiveWindow();
  useSelectionStore.setState({ toast: null, toasts: [], dialog: null });
  useKiwoomLinkStore.setState({
    status: null,
    kiwoom: null,
    source: null,
    pushes: 0,
    sourcePushes: 0,
    sourceRevision: 0,
  });
});

resetDomAfterEach();

test("반복 방향키 대기 중 enabled가 꺼지면 150ms 타이머가 취소되어 차트 전환과 미리보기 잔류가 일어나지 않는다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("000660");
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

  view.rerender(
    <QueryClientProvider client={view.client}>
      <RankingKeysHarness enabled={false} sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />
    </QueryClientProvider>,
  );
  expect(activeRow.get()).toBe("005930");

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  view.client.clear();
});

test("반복 방향키 대기 중 resetKey가 바뀌면 상장 밖 줄 예약 커밋과 알림이 모두 취소된다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자", true),
    makeRow(2, "900999", "상장 밖 종목", false),
    makeRow(3, "035420", "NAVER", true),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("900999");
  expect(useSelectionStore.getState().toast).toBeNull();

  view.rerender(
    <QueryClientProvider client={view.client}>
      <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeVolume" />
    </QueryClientProvider>,
  );
  expect(activeRow.get()).toBe("005930");

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  view.client.clear();
});

test("RankingWindow 연결이 끊겨도 활성 목록 창 소유를 유지해 조건검색 가로채기를 막고 대기 타이머를 취소한다", async () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];
  stubFetch((call) => {
    if (call.pathname === "/api/rankings") return { body: makeRankingPage(rows) };
    return undefined;
  });
  useKiwoomLinkStore.getState().receivePush(makeLinkStatus("connected"));

  const view = renderWithProviders(<RankingWindow id={ranking} />, { withToast: false });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(view.getAllByTestId("ranking-row")).toHaveLength(3);
  touchWindow(ranking);
  expect(activeListWindow()).toBe(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(view.container.querySelector('tr[data-code="000660"]')?.getAttribute("data-active")).toBe("true");
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

  act(() => {
    useKiwoomLinkStore.getState().receivePush(makeLinkStatus("disconnected"));
  });

  expect(activeListWindow()).toBe(ranking);

  const onSelect = vi.fn();
  const screenerEvent = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
  handleResultKey(screenerEvent, { rows: SCREENER_ROWS, active: "005930", onSelect, onRun: vi.fn() });
  expect(onSelect).not.toHaveBeenCalled();

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();

  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  view.client.clear();
});

test("RankingWindow가 한투 미지원 순위 종류로 바뀌어도 활성 목록 창 소유를 유지하고 예약 커밋과 방향키를 막는다", async () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
  ];
  stubFetch((call) => {
    if (call.pathname === "/api/rankings") return { body: makeRankingPage(rows) };
    return undefined;
  });
  useKiwoomLinkStore.getState().receivePush(makeLinkStatus("connected"));

  const view = renderWithProviders(<RankingWindow id={ranking} />, { withToast: false });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(view.getAllByTestId("ranking-row")).toHaveLength(2);
  touchWindow(ranking);
  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(view.container.querySelector('tr[data-code="000660"]')?.getAttribute("data-active")).toBe("true");

  act(() => {
    useKiwoomLinkStore.getState().receiveSourcePush(makeKisSourceWithoutTradeAmount());
  });

  expect(view.getByTestId("ranking-unavailable")).toBeTruthy();
  expect(activeListWindow()).toBe(ranking);

  const onSelect = vi.fn();
  const screenerEvent = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
  handleResultKey(screenerEvent, { rows: SCREENER_ROWS, active: "005930", onSelect, onRun: vi.fn() });
  expect(onSelect).not.toHaveBeenCalled();

  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

  fireEvent.keyDown(window, { key: "ArrowDown" });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  view.client.clear();
});

test("반복 방향키 대기 중 검색 대화상자·메뉴·다른 창 전환·inert 상태가 되면 커밋을 취소하고 미리보기를 지운다", () => {
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];

  const runBlockedCase = (
    triggerBlock: (ctx: { cell: WindowId; ranking: WindowId; rerenderInert: () => void }) => () => void,
    triggerCommit: "timer" | "keyup" = "timer",
  ) => {
    const { cell, ranking } = setupLinkedRanking();
    const activeRow = createRankingActiveRowStore(ranking);
    const view = renderWithProviders(
      <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
      { withToast: false },
    );
    touchWindow(ranking);

    fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
    expect(activeRow.get()).toBe("000660");
    expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

    const cleanupBlock = triggerBlock({
      cell,
      ranking,
      rerenderInert: () => {
        view.rerender(
          <QueryClientProvider client={view.client}>
            <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" inert />
          </QueryClientProvider>,
        );
      },
    });

    if (triggerCommit === "keyup") {
      fireEvent.keyUp(window, { key: "ArrowDown" });
    }
    act(() => {
      vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
    });
    if (triggerCommit === "timer") {
      fireEvent.keyUp(window, { key: "ArrowDown" });
    }

    expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
    expect(activeRow.get()).toBe("005930");

    cleanupBlock();
    view.unmount();
    view.client.clear();
  };

  runBlockedCase(() => {
    useSelectionStore.getState().openSearch();
    return () => useSelectionStore.setState({ dialog: null });
  }, "timer");

  runBlockedCase(() => {
    useSelectionStore.getState().openSearch();
    return () => useSelectionStore.setState({ dialog: null });
  }, "keyup");

  runBlockedCase(() => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    return () => menu.remove();
  }, "timer");

  runBlockedCase(({ cell }) => {
    touchWindow(cell);
    return () => {};
  }, "timer");

  runBlockedCase(({ rerenderInert }) => {
    rerenderInert();
    return () => {};
  }, "timer");
});

test("반복 이동 대기 중 Shift는 미리보기를 유지하고 Shift+F10은 미리보기 줄 메뉴를 연 뒤 예약 커밋을 취소한다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingTableKeysHarness sender={ranking} rows={rows} activeRow={activeRow} />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("000660");
  const previewRow = view.container.querySelector<HTMLElement>('tbody tr[data-code="000660"]');
  expect(previewRow).not.toBeNull();

  fireEvent.keyDown(previewRow!, { key: "Shift", shiftKey: true });
  expect(activeRow.get()).toBe("000660");

  fireEvent.keyDown(previewRow!, { key: "F10", shiftKey: true });
  expect(view.getByRole("menu", { name: "SK하이닉스 행 동작" })).toBeTruthy();

  fireEvent.keyUp(window, { key: "ArrowDown" });
  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("005930");
  view.unmount();
  view.client.clear();
});

test("상장 밖 줄로 반복 이동 중 Enter로 확정하면 알림이 한 번만 뜨고 뒤따르는 keyup과 150ms 타이머는 중복 실행되지 않는다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자", true),
    makeRow(2, "900999", "상장 밖 종목", false),
    makeRow(3, "035420", "NAVER", true),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingTableKeysHarness sender={ranking} rows={rows} activeRow={activeRow} />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("900999");
  expect(useSelectionStore.getState().toasts).toHaveLength(0);

  const unlistedRow = view.container.querySelector<HTMLElement>('tbody tr[data-code="900999"]');
  expect(unlistedRow).not.toBeNull();
  fireEvent.keyDown(unlistedRow!, { key: "Enter" });

  expect(useSelectionStore.getState().toasts).toHaveLength(1);
  expect(useSelectionStore.getState().toast?.text).toBe(UNLISTED_NOTICE);

  fireEvent.keyUp(window, { key: "ArrowDown" });
  act(() => {
    vi.advanceTimersByTime(LIST_REPEAT_COMMIT_MS + 50);
  });

  expect(useSelectionStore.getState().toasts).toHaveLength(1);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("900999");
  view.client.clear();
});

test("반복 이동 대기 중 반대 방향 키 keyup은 조기 확정하지 않고 누른 방향 키 keyup만 확정한다", () => {
  const { cell, ranking } = setupLinkedRanking();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자"),
    makeRow(2, "000660", "SK하이닉스"),
    makeRow(3, "035420", "NAVER"),
  ];
  const activeRow = createRankingActiveRowStore(ranking);

  const view = renderWithProviders(
    <RankingKeysHarness enabled sender={ranking} rows={rows} activeRow={activeRow} resetKey="tradeAmount" />,
    { withToast: false },
  );
  touchWindow(ranking);

  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(activeRow.get()).toBe("000660");
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");

  fireEvent.keyUp(window, { key: "ArrowUp" });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(activeRow.get()).toBe("000660");

  fireEvent.keyUp(window, { key: "ArrowDown" });
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("000660");
  expect(activeRow.get()).toBe("000660");
  view.client.clear();
});
