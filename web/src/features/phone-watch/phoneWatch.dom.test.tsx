// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { type PhoneScreenProps, usePhoneShellStore } from "../phone-shell";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, PHONE_VIRTUAL_MAX_ROWS } from "../phone-ui";
import { watchLeaseCoordinator } from "../watch/watchLease";
import { PhoneWatchRowMenu } from "./PhoneWatchRowMenu";
import PhoneWatchScreen from "./screen";
import { phoneSparklineBook } from "./sparklineBook";

function makeClient(symbols: readonly string[]): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const code of symbols) {
    const info: SymbolInfo = {
      code,
      name: code === "005930" ? "삼성전자" : code === "000660" ? "SK하이닉스" : `종목${code}`,
      market: "kospi",
      kind: "common",
      nxtEnabled: false,
    };
    client.setQueryData(["symbol", code], info);
  }
  return client;
}

function renderWatch(
  symbols: readonly string[],
  overrides: Partial<PhoneScreenProps> = {},
) {
  useWatchlistStore.setState({
    lists: [
      {
        id: FIRST_WATCHLIST_ID,
        name: "기본",
        symbols: [...symbols],
        groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: [...symbols] }],
      },
    ],
    revision: 1,
    loadedRevision: 1,
  });
  const client = makeClient(symbols);
  const props: PhoneScreenProps = {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement>(),
    symbol: symbols[0] ?? "005930",
    section: null,
    stockContext: null,
    onOpenStock: vi.fn(),
    onOpenChart: vi.fn(),
    onCloseChart: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onOpenMenu: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
  const utils = render(
    <QueryClientProvider client={client}>
      <PhoneWatchScreen {...props} />
    </QueryClientProvider>,
  );
  return { ...utils, props, client };
}

beforeEach(() => {
  installDomShims();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/watch/micro")) {
      return new Response(JSON.stringify({ state: "disabled", rows: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  });
  watchLeaseCoordinator.reset();
  phoneSparklineBook.clear();
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({ density: "normal", symbol: "005930", watchListId: null });
});

resetDomAfterEach();

afterEach(() => {
  watchLeaseCoordinator.reset();
  vi.restoreAllMocks();
});

describe("PhoneWatchScreen DOM", () => {
  it("목록·표·지도 세 보기를 전환하고 행 탭 시 onOpenStock을 문맥과 함께 호출한다", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const onOpenStock = vi.fn();
    const { container } = renderWatch(["005930", "000660"], { onOpenStock });

    expect(container.querySelector("section[aria-label='관심종목']")).toBeTruthy();
    expect(container.querySelectorAll("svg.phone-spark")).toHaveLength(2);
    expect(container.querySelectorAll(".phone-consensus")).toHaveLength(2);

    const firstRow = container.querySelector("li[data-code='005930']")!;
    expect(firstRow.textContent).toContain("삼성전자");
    expect(firstRow.textContent).not.toContain("005930");
    fireEvent.click(firstRow.querySelector("[data-main]")!);
    expect(onOpenStock).toHaveBeenCalledWith(
      "005930",
      expect.objectContaining({
        context: expect.objectContaining({
          listSymbols: ["005930", "000660"],
          previewName: "삼성전자",
        }),
      }),
    );

    fireEvent.click(screen.getByRole("radio", { name: "표" }));
    expect(screen.getByRole("table", { name: "관심종목 시세 표" })).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "지도" }));
    expect(screen.getByRole("img", { name: "관심종목 지도" })).toBeTruthy();
    getContext.mockRestore();
  });

  it("200종목에서 DOM 행 30 이하와 임대 종목 24 이하를 지키고 liveActive=false에서 임대를 0으로 끊는다", () => {
    const symbols200 = Array.from({ length: 200 }, (_, i) => String(100000 + i));
    const { container, rerender, props, client } = renderWatch(symbols200);

    const domRows = container.querySelectorAll("li[data-code]");
    expect(domRows.length).toBeGreaterThan(0);
    expect(domRows.length).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);

    const leasedActive = watchLeaseCoordinator.leased();
    expect(leasedActive.length).toBeGreaterThan(0);
    expect(leasedActive.length).toBeLessThanOrEqual(PHONE_MAX_QUOTE_SUBSCRIPTIONS);

    act(() => {
      rerender(
        <QueryClientProvider client={client}>
          <PhoneWatchScreen {...props} active={false} liveActive={false} />
        </QueryClientProvider>,
      );
    });

    expect(container.querySelector("section[aria-label='관심종목']")).toBeNull();
    expect(watchLeaseCoordinator.leased()).toEqual([]);
  });

  it("왼쪽 밀기로 빼기를 열고 누르면 목록에서 뺀다", () => {
    const { container } = renderWatch(["005930", "000660"]);
    const row = container.querySelector("li[data-code='005930']")!;
    const surface = row.querySelector("[data-swipe-surface]") as HTMLDivElement;

    expect(surface.className).toContain("touch-pan-y");

    fireEvent.pointerDown(surface, { pointerId: 1, button: 0, clientX: 200, clientY: 20 });
    fireEvent.pointerMove(surface, { pointerId: 1, button: 0, clientX: 120, clientY: 22 });
    fireEvent.pointerUp(surface, { pointerId: 1, button: 0, clientX: 120, clientY: 22 });

    fireEvent.click(screen.getByRole("button", { name: "삼성전자 빼기" }));
    expect(container.querySelector("li[data-code='005930']")).toBeNull();
    expect(container.querySelector("li[data-code='000660']")).not.toBeNull();
  });

  it("빈 관심종목에 첫 종목이 추가되면 scrollRef가 실제 목록 스크롤러에 연결된다", () => {
    const { container, props } = renderWatch([]);
    expect(container.querySelector("li[data-code]")).toBeNull();

    act(() => {
      useWatchlistStore.getState().addAll(FIRST_WATCHLIST_ID, ["005930"]);
    });

    const row = container.querySelector("li[data-code='005930']");
    expect(row).not.toBeNull();
    expect(props.scrollRef.current).not.toBeNull();
    expect(props.scrollRef.current?.contains(row!)).toBe(true);
  });

  it("순서 끌기 도중 언마운트되면 window 포인터 리스너를 정리해 스토어 순서를 변조하지 않는다", () => {
    const { container, unmount } = renderWatch(["005930", "000660"]);

    fireEvent.click(screen.getByRole("button", { name: "편집" }));
    const handle = container.querySelector("li[data-code='005930'] [data-watch-drag-handle]")!;
    fireEvent.pointerDown(handle, { pointerId: 7, button: 0, clientY: 10 });

    unmount();

    fireEvent.pointerMove(window, { pointerId: 7, clientY: 80 });
    fireEvent.pointerUp(window, { pointerId: 7, clientY: 80 });

    const symbols = useWatchlistStore.getState().lists[0]!.symbols;
    expect(symbols).toEqual(["005930", "000660"]);
  });

  it("머리 목록 선택기로 활성 목록을 바꾸면 해당 목록 종목만 보이고 watchListId가 유지된다", () => {
    const { container } = renderWatch(["005930"]);
    act(() => {
      useWatchlistStore.setState({
        lists: [
          {
            id: FIRST_WATCHLIST_ID,
            name: "기본",
            symbols: ["005930"],
            groups: [{ id: FIRST_WATCH_GROUP_ID, name: "", symbols: ["005930"] }],
          },
          {
            id: "list-swing",
            name: "스윙",
            symbols: ["000660"],
            groups: [{ id: "group-swing", name: "", symbols: ["000660"] }],
          },
        ],
        revision: 2,
        loadedRevision: 2,
      });
    });

    expect(container.querySelector("li[data-code='005930']")).not.toBeNull();
    expect(container.querySelector("li[data-code='000660']")).toBeNull();

    const trigger = container.querySelector<HTMLButtonElement>("[data-phone-watch-list-picker]")!;
    expect(trigger.textContent).toContain("기본");
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole("menuitemradio", { name: /^스윙/ }));
    expect(usePhoneShellStore.getState().watchListId).toBe("list-swing");
    expect(container.querySelector("li[data-code='005930']")).toBeNull();
    expect(container.querySelector("li[data-code='000660']")).not.toBeNull();
    expect(trigger.textContent).toContain("스윙");
  });

  it.each([true, false])("휴대폰 행 메뉴는 canArrange=%s일 때도 다른 목록으로 옮기기·복사를 보이고 피커를 연다", (canArrange) => {
    const baseList = {
      id: FIRST_WATCHLIST_ID,
      name: "기본",
      symbols: ["005930", "000660"],
      groups: [{ id: FIRST_WATCH_GROUP_ID, name: "", symbols: ["005930", "000660"] }],
    };
    const swingList = {
      id: "list-swing",
      name: "스윙",
      symbols: ["035420"],
      groups: [{ id: "group-swing", name: "", symbols: ["035420"] }],
    };
    useWatchlistStore.setState({
      lists: [baseList, swingList],
      revision: 1,
      loadedRevision: 1,
    });
    const root = createRef<HTMLDivElement>();
    const focusTarget = createRef<HTMLButtonElement>();
    const onClose = vi.fn();
    render(
      <div ref={root}>
        <button ref={focusTarget} type="button">행</button>
        <PhoneWatchRowMenu
          list={baseList}
          listSymbols={baseList.symbols}
          menu={{ row: { code: "005930", groupId: FIRST_WATCH_GROUP_ID }, name: "삼성전자", x: 40, y: 80 }}
          canArrange={canArrange}
          root={root}
          focusTarget={focusTarget}
          onOpenStock={vi.fn()}
          onMoveRow={vi.fn()}
          onEditMemo={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );

    const rowMenu = screen.getByRole("menu", { name: "삼성전자 행 동작" });
    expect(within(rowMenu).getByRole("menuitem", { name: /^다른 목록으로 옮기기/ })).toBeTruthy();
    expect(within(rowMenu).getByRole("menuitem", { name: /^다른 목록에 복사/ })).toBeTruthy();

    fireEvent.click(within(rowMenu).getByRole("menuitem", { name: /^다른 목록으로 옮기기/ }));
    const moveMenu = screen.getByRole("menu", { name: "삼성전자 다른 목록으로 옮기기" });
    expect(moveMenu.textContent).toContain("삼성전자 · 옮길 곳");
    expect(moveMenu.className).toContain("fixed");

    fireEvent.click(within(moveMenu).getByRole("button", { name: "뒤로" }));
    expect(screen.getByRole("menu", { name: "삼성전자 행 동작" })).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /^다른 목록에 복사/ }));
    const copyMenu = screen.getByRole("menu", { name: "삼성전자 다른 목록에 복사" });
    expect(copyMenu.textContent).toContain("삼성전자 · 복사할 곳");
    fireEvent.click(within(copyMenu).getByRole("menuitem", { name: /^스윙/ }));
    expect(onClose).toHaveBeenCalledWith(true);
    expect(useWatchlistStore.getState().lists.find((l) => l.id === "list-swing")?.symbols).toEqual(["035420", "005930"]);
  });
});
