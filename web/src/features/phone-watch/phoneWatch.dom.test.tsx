// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { usePersistStore } from "../../stores/persist";
import { quoteBook } from "../../stores/realtime";
import { stubQuoteBook } from "../../test/stubQuoteBook";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { watchMicroBook } from "../../stores/watchMicro";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import {
  PhoneHeaderSlotsProvider,
  type PhoneScreenProps,
  PhoneShellHeader,
  usePhoneShellStore,
} from "../phone-shell";
import { PhoneViewRow } from "../phone-shell/PhoneViewRow";
import { PhoneViewsProvider, usePhoneViewRegistry } from "../phone-shell/phoneViews";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS, PHONE_VIRTUAL_MAX_ROWS } from "../phone-ui";
import { watchLeaseCoordinator } from "../watch/watchLease";
import { PhoneWatchRowMenu } from "./PhoneWatchRowMenu";
import { PhoneWatchMemoRow } from "./PhoneWatchMemoRow";
import PhoneWatchScreen from "./screen";

function makeClient(
  symbols: readonly string[],
  kindOverrides: Readonly<Record<string, SymbolInfo["kind"]>> = {},
): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const code of symbols) {
    const info: SymbolInfo = {
      code,
      name:
        code === "005930"
          ? "삼성전자"
          : code === "000660"
            ? "SK하이닉스"
            : code === "069500"
              ? "KODEX 200"
              : `종목${code}`,
      market: "kospi",
      kind: kindOverrides[code] ?? "common",
      nxtEnabled: true,
    };
    client.setQueryData(["symbol", code], info);
  }
  return client;
}

function ViewRowHost({ children }: { readonly children: ReactNode }) {
  const { registered, register } = usePhoneViewRegistry();
  return (
    <PhoneViewsProvider register={register}>
      {registered && <PhoneViewRow {...registered} />}
      {children}
    </PhoneViewsProvider>
  );
}

function WatchHarness({
  client,
  screenProps,
}: {
  readonly client: QueryClient;
  readonly screenProps: PhoneScreenProps;
}) {
  return (
    <QueryClientProvider client={client}>
      <PhoneHeaderSlotsProvider>
        <PhoneShellHeader title="관심종목" onOpenSearch={screenProps.onOpenSearch} />
        <ViewRowHost>
          <PhoneWatchScreen {...screenProps} />
        </ViewRowHost>
      </PhoneHeaderSlotsProvider>
    </QueryClientProvider>
  );
}

function chooseView(name: string) {
  fireEvent.click(screen.getByTestId("phone-watch-view-btn"));
  const items = [...screen.queryAllByRole("menuitemradio"), ...screen.queryAllByRole("menuitem")];
  fireEvent.click(items.find((item) => item.textContent === name)!);
}

function renderWatch(
  symbols: readonly string[],
  overrides: Partial<PhoneScreenProps> = {},
  kindOverrides: Readonly<Record<string, SymbolInfo["kind"]>> = {},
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
  const client = makeClient(symbols, kindOverrides);
  const props: PhoneScreenProps = {
    active: true,
    liveActive: true,
    scrollRef: createRef<HTMLDivElement>(),
    symbol: symbols[0] ?? "005930",
    section: null,
    stockContext: null,
    onOpenStock: vi.fn(),
    onOpenScreen: vi.fn(),
    onOpenFlow: vi.fn(),
    onSetSection: vi.fn(),
    onBack: vi.fn(),
    onOpenSearch: vi.fn(),
    ...overrides,
  };
  const utils = render(<WatchHarness client={client} screenProps={props} />);
  return { ...utils, props, client };
}

beforeEach(() => {
  installDomShims();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/watch/micro")) {
      return new Response(JSON.stringify({ state: "disabled", rows: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  watchLeaseCoordinator.reset();
  quoteBook.clear();
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useSelectionStore.setState({ dialog: null });
  usePhoneShellStore.setState({
    density: "normal",
    symbol: "005930",
    watchListId: null,
    watchTab: "list",
  });
});

resetDomAfterEach();

afterEach(() => {
  watchLeaseCoordinator.reset();
  quoteBook.clear();
  vi.restoreAllMocks();
});

describe("PhoneWatchMemoRow DOM", () => {
  it("그룹 평균에 예상체결가가 하나라도 있으면 *를 붙이고 평균이 같은 첫 체결에 떼어낸다", () => {
    const book = stubQuoteBook();
    book.set("005930", "realtime", 1);
    book.set("000660", "expected", 3);
    const noop = () => {};
    const { container } = render(
      <QueryClientProvider client={makeClient(["005930", "000660"])}>
        <PhoneWatchMemoRow
          group={{ id: "g", name: "반도체", symbols: ["005930", "000660"] }}
          head="memo"
          editing={false}
          onEdit={noop}
          onMenu={noop}
          onRemove={noop}
          onStep={noop}
        />
      </QueryClientProvider>,
    );
    const average = () => container.querySelector(".phone-watch-memo-rate")?.textContent;
    expect(average()).toBe("▲ 2.00%* 예상체결");
    act(() => book.set("000660", "realtime", 3));
    expect(average()).toBe("▲ 2.00%");
  });
});

describe("PhoneWatchScreen DOM", () => {
  it("공용 PhoneStockRow와 누운 봉을 그리고 머리의 보기 단추로 목록·표·지도·편집을 전환한다", () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const quoteMap = new Map([
      [
        "005930",
        {
          quote: {
            symbol: "005930",
            price: 72_000,
            change: 1_500,
            changeRate: 2.13,
            open: 70_800,
            high: 72_500,
            low: 70_400,
            volume: 1_200_000,
            tradedMillionWon: 85_000,
            t: 1_794_186_000,
            venue: "combined" as const,
            source: "realtime" as const,
          },
          limited: false,
          stale: false,
        },
      ],
      [
        "069500",
        {
          quote: {
            symbol: "069500",
            price: 36_400,
            change: -200,
            changeRate: -0.55,
            volume: 420_000,
            tradedMillionWon: 15_000,
            t: 1_794_186_000,
            venue: "combined" as const,
            source: "realtime" as const,
          },
          limited: false,
          stale: false,
        },
      ],
    ]);
    const emptyQuote = { quote: undefined, limited: false, stale: false };
    vi.spyOn(quoteBook, "get").mockImplementation((code) => quoteMap.get(code) ?? emptyQuote);
    const readyMicro = { whaleNetMillionWon: 400, programNetMillionWon: 350 };
    const emptyMicro = { whaleNetMillionWon: undefined, programNetMillionWon: undefined };
    vi.spyOn(watchMicroBook, "get").mockImplementation((code) =>
      code === "005930" ? readyMicro : emptyMicro,
    );

    const onOpenStock = vi.fn();
    const { container } = renderWatch(["005930", "069500"], { onOpenStock }, { "069500": "etf" });

    expect(container.querySelector("section[aria-label='관심종목']")).toBeTruthy();
    expect(container.querySelectorAll("svg.phone-spark")).toHaveLength(0);
    expect(container.querySelectorAll(".phone-consensus")).toHaveLength(0);
    expect(container.querySelectorAll(".phone-stock-row")).toHaveLength(2);
    expect(container.querySelectorAll("[data-horizontal-candle]")).toHaveLength(1);

    const firstRow = container.querySelector("li[data-code='005930']")!;
    expect(firstRow.textContent).toContain("삼성전자");
    expect(firstRow.textContent).toContain("3축 매수");
    expect(firstRow.textContent).not.toContain("005930");
    expect(firstRow.textContent).not.toContain("코스피");
    expect(firstRow.querySelector("[data-horizontal-candle]")).not.toBeNull();

    const etfRow = container.querySelector("li[data-code='069500']")!;
    expect(etfRow.querySelector("[data-horizontal-candle]")).toBeNull();
    expect(etfRow.querySelector(".symbol-mark")).not.toBeNull();
    expect(etfRow.querySelector(".symbol-mark img")).toBeNull();

    fireEvent.click(firstRow.querySelector("[data-main]")!);
    expect(onOpenStock).toHaveBeenCalledWith(
      "005930",
      expect.objectContaining({
        context: expect.objectContaining({
          listSymbols: ["005930", "069500"],
          previewName: "삼성전자",
        }),
      }),
    );

    expect(screen.queryByTestId("phone-bottom-bar")).toBeNull();
    fireEvent.click(screen.getByTestId("phone-watch-view-btn"));
    expect(screen.getAllByRole("menuitemradio").map((el) => el.textContent)).toEqual(["목록", "표", "지도"]);
    expect(screen.getByRole("menuitem", { name: "목록 편집" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("phone-watch-view-btn"));

    chooseView("표");
    expect(screen.getByRole("table", { name: "관심종목 시세 표" })).toBeTruthy();
    expect(usePhoneShellStore.getState().watchTab).toBe("table");

    chooseView("지도");
    expect(screen.getByRole("img", { name: "관심종목 지도" })).toBeTruthy();
    expect(usePhoneShellStore.getState().watchTab).toBe("map");

    chooseView("목록 편집");
    expect(usePhoneShellStore.getState().watchTab).toBe("edit");
    expect(container.querySelector("section[data-watch-view='edit']")).not.toBeNull();
    expect(container.querySelectorAll("[data-watch-edit-remove]")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "보기 설정" })).toBeNull();
    expect(screen.getByRole("button", { name: "관심종목에 넣기" })).toBeTruthy();
    getContext.mockRestore();
  });

  it("편집 탭에서 화면을 벗어나면 목록으로 돌아가고 표·지도 탭은 유지한다", () => {
    const { rerender, props, client } = renderWatch(["005930", "000660"]);

    chooseView("목록 편집");
    expect(usePhoneShellStore.getState().watchTab).toBe("edit");

    act(() => {
      rerender(<WatchHarness client={client} screenProps={{ ...props, active: false, liveActive: false }} />);
    });
    expect(usePhoneShellStore.getState().watchTab).toBe("list");

    act(() => {
      rerender(<WatchHarness client={client} screenProps={{ ...props, active: true, liveActive: true }} />);
    });
    chooseView("표");
    expect(usePhoneShellStore.getState().watchTab).toBe("table");

    act(() => {
      rerender(<WatchHarness client={client} screenProps={{ ...props, active: false, liveActive: false }} />);
    });
    expect(usePhoneShellStore.getState().watchTab).toBe("table");
  });

  it("section=edit로 진입했다가 비활성 후 돌아와도 편집으로 되돌리지 않고 탭 전환 시 onSetSection을 갱신한다", () => {
    const onSetSection = vi.fn();
    const { rerender, props, client } = renderWatch(["005930", "000660"], {
      section: "edit",
      onSetSection,
    });
    expect(usePhoneShellStore.getState().watchTab).toBe("edit");

    fireEvent.click(screen.getByRole("button", { name: "편집 끝내기" }));
    expect(onSetSection).toHaveBeenCalledWith("list");
    expect(usePhoneShellStore.getState().watchTab).toBe("list");

    act(() => {
      rerender(
        <WatchHarness
          client={client}
          screenProps={{ ...props, section: "edit", active: false, liveActive: false, onSetSection }}
        />,
      );
    });
    act(() => {
      rerender(
        <WatchHarness
          client={client}
          screenProps={{ ...props, section: "edit", active: true, liveActive: true, onSetSection }}
        />,
      );
    });
    expect(usePhoneShellStore.getState().watchTab).toBe("list");
  });

  it("머리글 보기 설정 시트에서 줄 높이와 표 열을 바꾸면 즉시 반영된다", () => {
    const { container } = renderWatch(["005930", "000660"]);
    const header = screen.getByTestId("phone-site-header");

    expect(within(header).getByRole("button", { name: /^정렬:/ })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "관심종목에 넣기" })).toBeTruthy();

    fireEvent.click(within(header).getByRole("button", { name: "보기 설정" }));
    const sheet = screen.getByRole("dialog", { name: "보기 설정" });

    fireEvent.click(within(sheet).getByRole("radio", { name: "촘촘" }));
    expect(usePhoneShellStore.getState().density).toBe("compact");
    expect((container.querySelector("li[data-code='005930']") as HTMLElement).style.height).toBe("44px");

    const tradedSwitch = within(sheet).getByRole("switch", { name: "거래대금" });
    expect(tradedSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(tradedSwitch);
    expect(useUiStore.getState().prefs.watchColumns).toContain("tradedValue");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "보기 설정" })).toBeNull();

    chooseView("표");
    const table = screen.getByRole("table", { name: "관심종목 시세 표" });
    expect(within(table).getByRole("columnheader", { name: "종목" })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "거래대금" })).toBeTruthy();
    expect(within(table).queryByRole("columnheader", { name: "거래량" })).toBeNull();
  });

  it("편집 모드의 왼쪽 빼기 단추로 종목을 목록에서 뺀다", () => {
    const { container } = renderWatch(["005930", "000660"]);
    chooseView("목록 편집");
    fireEvent.click(screen.getByRole("button", { name: "삼성전자 빼기" }));
    expect(container.querySelector("li[data-code='005930']")).toBeNull();
    expect(container.querySelector("li[data-code='000660']")).not.toBeNull();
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
      rerender(<WatchHarness client={client} screenProps={{ ...props, active: false, liveActive: false }} />);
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

  it("빈 목록은 읽었으면 없다고, 읽지 못했으면 불러오지 못했다고 알린다", () => {
    usePersistStore.setState({ phase: { kind: "ready" } });
    renderWatch([]);
    expect(screen.getByText("관심종목이 없습니다")).toBeTruthy();
    expect(screen.queryByText("관심종목을 불러오지 못했습니다")).toBeNull();

    act(() => usePersistStore.getState().setPhase({ kind: "offline", message: "" }));
    expect(screen.getByText("관심종목을 불러오지 못했습니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(screen.queryByText("관심종목이 없습니다")).toBeNull();
  });

  it("순서 끌기 도중 언마운트되면 window 포인터 리스너를 정리해 스토어 순서를 변조하지 않는다", () => {
    const { container, unmount } = renderWatch(["005930", "000660"]);

    chooseView("목록 편집");
    const handle = container.querySelector("li[data-code='005930'] [data-watch-drag-handle]")!;
    fireEvent.pointerDown(handle, { pointerId: 7, button: 0, clientY: 10 });

    unmount();

    fireEvent.pointerMove(window, { pointerId: 7, clientY: 80 });
    fireEvent.pointerUp(window, { pointerId: 7, clientY: 80 });

    const symbols = useWatchlistStore.getState().lists[0]!.symbols;
    expect(symbols).toEqual(["005930", "000660"]);
  });

  it("이름 줄에서 활성 목록을 바꾸면 해당 목록 종목만 보이고 watchListId가 유지된다", () => {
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

    const viewRow = screen.getByTestId("phone-view-row");
    expect(within(viewRow).getByRole("tab", { name: "기본" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(viewRow).getByRole("tab", { name: "스윙" }));
    expect(usePhoneShellStore.getState().watchListId).toBe("list-swing");
    expect(container.querySelector("li[data-code='005930']")).toBeNull();
    expect(container.querySelector("li[data-code='000660']")).not.toBeNull();
    expect(within(viewRow).getByRole("tab", { name: "스윙" }).getAttribute("aria-selected")).toBe("true");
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
