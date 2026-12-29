// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HeatmapBoard } from "../../api/generated/HeatmapBoard";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { HeatmapThemes } from "../../api/generated/HeatmapThemes";
import type { Quote } from "../../api/generated/Quote";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import { useServerModeStore } from "../../api/serverMode";
import type { QuoteEvent } from "../../feed/marketSocket";
import { useSessionCapabilitiesStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { marketSocket, quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { HeatmapPage } from "./HeatmapPage";
import { useThemeSelection } from "./themeSelection";
import { HEATMAP_PREFS_STORAGE_KEY } from "./settings";

const NAMES: Record<string, string> = {
  "005930": "삼성전자",
  "000660": "SK하이닉스",
  "028260": "삼성물산",
  "086520": "에코프로",
};

const INITIAL_THEMES: HeatmapThemes = {
  revision: 100,
  themes: [
    { id: "chips", name: "반도체", symbols: ["005930", "000660"] },
    { id: "holding", name: "지주", symbols: ["028260", "086520"] },
  ],
};

function boardFrom(doc: HeatmapThemes): HeatmapBoard {
  return {
    revision: doc.revision,
    order: "rate",
    asOf: 1_794_186_000,
    source: "mine",
    catalog: null,
    themes: doc.themes.map((t) => ({
      id: t.id,
      name: t.name,
      summary: null,
      members: t.symbols.map((symbol) => ({
        symbol,
        name: NAMES[symbol] ?? symbol,
        price: 70_000,
        changeRate: 2.0,
        tradedMillionWon: 100_000,
      })),
      missing: [],
    })),
  };
}

function setupHeatmap(
  initial: HeatmapThemes = INITIAL_THEMES,
  options: { rejectPut?: boolean; holdPut?: boolean; catalog?: HeatmapCatalog | "error" } = {},
) {
  let doc: HeatmapThemes = structuredClone(initial);
  const puts: HeatmapThemes[] = [];
  const catalogHits: string[] = [];
  const api = stubFetch(({ method, pathname, url, json }) => {
    if (pathname === "/api/heatmap/board") return { body: boardFrom(doc) };
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/v1/heatmap/catalog") {
      catalogHits.push(method);
      if (options.catalog === "error") {
        return { status: 500, body: { code: "internal", message: "카탈로그 오류" } };
      }
      return { body: options.catalog ?? { version: 0, updatedAtMs: 0, themes: [] } };
    }
    if (pathname === "/v1/documents/heatmap_themes/main") {
      if (method === "PUT") {
        const envelope = json() as { body: HeatmapThemes };
        const body = envelope.body;
        puts.push(body);
        if (options.rejectPut) {
          return { status: 500, body: { code: "internal", message: "서버 저장 거부" } };
        }
        doc = structuredClone(body);
        return { body: { kind: "heatmap_themes", id: "main", version: puts.length + 1, deleted: false, body: doc, updatedAtMs: 1_794_186_000_000 } };
      }
      return { body: { kind: "heatmap_themes", id: "main", version: puts.length + 1, deleted: false, body: doc, updatedAtMs: 1_794_186_000_000 } };
    }
    if (pathname === "/api/heatmap/themes") {
      if (method === "PUT") {
        const body = json() as HeatmapThemes;
        puts.push(body);
        if (options.holdPut) return new Promise<never>(() => {});
        if (options.rejectPut) {
          return { status: 500, body: { error: { code: "internal", message: "서버 저장 거부", reason: null, retryAt: null, manualActionRequired: false } } };
        }
        if (body.revision <= doc.revision) {
          return { status: 409, body: { error: { code: "stale_revision", message: "경쟁 저장", reason: null, retryAt: null, manualActionRequired: false } } };
        }
        doc = structuredClone(body);
        return { body: doc };
      }
      return { body: doc };
    }
    if (pathname === "/api/symbols") {
      const q = url.searchParams.get("q") ?? "";
      return {
        body: [
          { code: "005930", name: "삼성전자", market: "kospi", listed: true, kind: "common" },
          { code: "086520", name: "에코프로", market: "kosdaq", listed: true, kind: "stock" },
          { code: "001", name: "코스피 지수", market: "kospi", listed: true, kind: "index" },
        ].filter((s) => s.name.includes(q) || s.code.includes(q)),
      };
    }
    if (pathname.startsWith("/api/symbols/")) {
      const code = decodeURIComponent(pathname.slice("/api/symbols/".length));
      return { body: { code, name: NAMES[code] ?? code, market: "kospi", kind: "common", nxtEnabled: false } };
    }
    return { body: {} };
  });

  return { api, puts, catalogHits, getDoc: () => doc, setDoc: (next: HeatmapThemes) => { doc = next; } };
}

beforeEach(() => {
  useThemeSelection.setState({ themeId: null });
  localStorage.removeItem(HEATMAP_PREFS_STORAGE_KEY);
  useServerModeStore.setState({ kind: "local" });
  useSessionCapabilitiesStore.setState({ catalogEditor: false, accountId: null });
  useAccountStore.setState({ status: null, pushes: 0, loginFailure: null });
  useUiStore.setState((state) => ({ extra: {}, revision: state.revision }));
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useWatchlistStore.setState({
    revision: 10,
    lists: [{
      id: "L",
      name: "기본",
      symbols: ["005930", "028260"],
      groups: [{ id: "g1", name: "반도체", symbols: ["005930"] }, { id: "g2", name: "조선", symbols: ["028260"] }],
    }],
  });
});

resetDomAfterEach();

const themeNav = () => within(screen.getByRole("list", { name: "테마" }));

function openTheme(name: string) {
  fireEvent.click(themeNav().getByText(name));
  return screen.getByRole("region", { name: `${name} 목록` });
}

test("테마 추가·인라인 종목 검색·이름 바꾸기(Esc 취소)·삭제 확인 및 Ctrl+Z 되돌리기", async () => {
  const env = setupHeatmap();
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  await screen.findByRole("region", { name: "반도체 목록" });
  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  const input = await screen.findByRole("textbox", { name: "새 테마 이름" });
  fireEvent.change(input, { target: { value: "로봇" } });
  fireEvent.submit(input.closest("form")!);

  const robotRegion = await screen.findByRole("region", { name: "로봇 목록" });
  await waitFor(() => expect(env.getDoc().themes.map((t) => t.name)).toEqual(["반도체", "지주", "로봇"]));

  fireEvent.change(within(robotRegion).getByRole("searchbox", { name: "로봇 종목 검색" }), { target: { value: "에코프로" } });
  fireEvent.click(await within(robotRegion).findByRole("button", { name: /에코프로/ }));
  await waitFor(() => expect(env.getDoc().themes[2]!.symbols).toEqual(["086520"]));

  const chipRegion = openTheme("반도체");
  fireEvent.click(within(chipRegion).getByRole("button", { name: "반도체 이름 바꾸기" }));
  const renameBox = within(chipRegion).getByRole("textbox", { name: "반도체 새 이름" });
  fireEvent.change(renameBox, { target: { value: "취소됨" } });
  fireEvent.keyDown(renameBox, { key: "Escape" });
  expect(env.getDoc().themes[0]!.name).toBe("반도체");

  fireEvent.click(within(chipRegion).getByRole("button", { name: "반도체 이름 바꾸기" }));
  const renameBox2 = within(chipRegion).getByRole("textbox", { name: "반도체 새 이름" });
  fireEvent.change(renameBox2, { target: { value: "반도체 소부장" } });
  fireEvent.keyDown(renameBox2, { key: "Enter" });
  await screen.findByRole("region", { name: "반도체 소부장 목록" });

  const holding = openTheme("지주");
  fireEvent.click(within(holding).getByRole("button", { name: /^지주 지우기$/ }));
  fireEvent.click(within(holding).getByRole("button", { name: "지주 지우기 확인" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "지주 목록" })).toBeNull());

  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(await themeNav().findByText("지주")).toBeTruthy();
  client.clear();
});

describe("동시호가에 편집으로 더한 종목의 테마 요약", () => {
  const ADDED = "086520";
  const at = (stamp: string) => Date.parse(`${stamp}+09:00`) / 1000;
  const lastTrade: Quote = { symbol: ADDED, price: 99_000, change: -1_000, changeRate: -1, volume: 1_000, tradedMillionWon: 100_000, t: at("2026-11-06T15:30:00"), source: "realtime", venue: "combined" };
  const fromStream: QuoteEvent = { type: "expected_price", venue: "combined", symbol: ADDED, price: 108_000, previousClose: 100_000, t: at("2026-11-09T08:55:00") };
  const fromLocalServer: QuoteEvent = { type: "quotes", venue: "combined", quotes: [{ ...lastTrade, price: 108_000, change: 8_000, changeRate: 8, volume: 0, t: at("2026-11-09T08:55:00"), source: "expected" }] };
  const keepLease = () => {};
  const releaseLease = (release: () => void) => release();
  const loseConnection = () => marketSocket.reportRealtime("reconnecting", at("2026-11-09T08:55:02"));

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(at("2026-11-09T08:55:01") * 1000);
    marketSocket.serveWithoutSocket(at("2026-11-09T08:55:01"));
  });

  afterEach(() => {
    marketSocket.routeWatch(null);
    marketSocket.stop();
    quoteBook.clear();
    vi.useRealTimers();
  });

  async function addDuringAuction(traded: QuoteEvent, expected: QuoteEvent, interrupt: (release: () => void) => void) {
    let emit: (event: QuoteEvent) => void = () => {};
    marketSocket.routeWatch({ watch: (_symbols, _venue, send) => { emit = send; }, stop: () => {} });
    const release = quoteBook.lease([ADDED]);
    await act(async () => {});
    emit(traded);
    emit(expected);
    expect(quoteBook.get(ADDED).quote).toMatchObject({ price: 108_000, source: "expected" });
    interrupt(release);
    await act(async () => {});
    expect(quoteBook.get(ADDED)).toMatchObject({ quote: { price: 108_000, source: "expected" }, stale: interrupt !== keepLease });

    setupHeatmap({ revision: 100, themes: INITIAL_THEMES.themes.slice(0, 1) }, { holdPut: true });
    const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
    const chips = await screen.findByRole("region", { name: "반도체 목록" });
    fireEvent.click(within(chips).getByRole("button", { name: "반도체 종목 추가" }));
    fireEvent.change(within(chips).getByRole("searchbox", { name: "반도체 종목 검색" }), { target: { value: "에코프로" } });
    fireEvent.click(await within(chips).findByRole("button", { name: /에코프로/ }));
    await waitFor(() => expect(chips.querySelector(`.hm-list-row[data-code="${ADDED}"]`)).not.toBeNull());
    return { chips, client };
  }

  test.each([
    ["구독 중인", fromStream, keepLease],
    ["구독이 풀린", fromStream, releaseLease],
    ["연결이 끊긴", fromStream, loseConnection],
    ["로컬 서버가 예상 시세를 준 뒤 구독이 풀린", fromLocalServer, releaseLease],
    ["로컬 서버가 예상 시세를 준 뒤 연결이 끊긴", fromLocalServer, loseConnection],
  ] as const)("%s 종목은 예상체결가가 아니라 마지막 체결로 센다", async (_name, expected, interrupt) => {
    const { chips, client } = await addDuringAuction({ type: "quotes", venue: "combined", quotes: [lastTrade] }, expected, interrupt);
    expect(within(chips).getByLabelText("상승 2 · 하락 1")).toBeTruthy();
    expect(chips.querySelector(".hm-theme-head")?.textContent).toContain("+1.00%");
    client.clear();
  });

  test.each([
    ["구독 중인", keepLease],
    ["구독이 풀린", releaseLease],
  ] as const)("%s 종목의 전일 종가를 모르면 등락률을 0으로 치지 않고 요약에서 뺀다", async (_name, interrupt) => {
    const unknownRate: QuoteEvent = { type: "quotes", venue: "combined", quotes: [{ ...lastTrade, change: 0, changeRate: 0 }], withoutPreviousClose: [ADDED] };
    const { chips, client } = await addDuringAuction(unknownRate, fromStream, interrupt);
    expect(within(chips).getByLabelText("상승 2 · 하락 0")).toBeTruthy();
    expect(chips.querySelector(".hm-theme-head")?.textContent).toContain("+2.00%");
    client.clear();
  });
});

test("종목 행에 호버 × 버튼이 렌더링되지 않고 우클릭 메뉴 빼기와 상단 고정 헤더가 동작한다", async () => {
  const env = setupHeatmap();
  const { container, client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  const chipRegion = await screen.findByRole("region", { name: "반도체 목록" });
  const row = chipRegion.querySelector('.hm-list-row[data-code="005930"]') as HTMLElement;
  expect(row).toBeTruthy();
  fireEvent.mouseEnter(row);
  fireEvent.focus(row);
  expect(row.querySelector(".hm-list-rm")).toBeNull();
  expect(within(row).queryByRole("button", { name: /빼기/ })).toBeNull();

  const stickyHead = container.querySelector(".hm-sticky-head");
  expect(stickyHead).toBeTruthy();
  expect(stickyHead!.querySelector(".hm-overview")).toBeTruthy();
  expect(container.querySelector(".page-float-bar .hm-toolbar")).toBeTruthy();

  fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
  const menu = await screen.findByRole("menu", { name: "삼성전자 칸 동작" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "이 테마에서 빼기" }));
  await waitFor(() => expect(env.getDoc().themes[0]!.symbols).toEqual(["000660"]));

  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  await waitFor(() => expect(env.getDoc().themes[0]!.symbols).toEqual(["005930", "000660"]));
  client.clear();
});

test("이름 검증·60종목 상한·빈 상태 관심종목 가져오기(원본 불변)·서버 거부 롤백·충돌 리베이스", async () => {
  const fullTheme: HeatmapTheme = { id: "full", name: "가득", symbols: Array.from({ length: 60 }, (_, i) => String(100000 + i)) };
  const env = setupHeatmap({ revision: 100, themes: [fullTheme] });
  const view1 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  await screen.findByRole("region", { name: "가득 목록" });
  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  const pop = await screen.findByRole("dialog", { name: "테마 추가" });
  const box = within(pop).getByRole("textbox", { name: "새 테마 이름" });
  fireEvent.change(box, { target: { value: "가득" } });
  fireEvent.submit(box.closest("form")!);
  expect(within(pop).getByRole("alert")).toBeTruthy();

  fireEvent.click(within(pop).getByRole("button", { name: /^모두/ }));
  await waitFor(() => expect(env.getDoc().themes.map((t) => t.name)).toEqual(["가득", "반도체", "조선"]));
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(2);
  view1.client.clear();
  view1.unmount();

  setupHeatmap(INITIAL_THEMES, { rejectPut: true });
  const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByRole("region", { name: "반도체 목록" });
  const holding = openTheme("지주");
  fireEvent.click(within(holding).getByRole("button", { name: /^지주 지우기$/ }));
  fireEvent.click(within(holding).getByRole("button", { name: "지주 지우기 확인" }));
  await waitFor(() => expect(screen.getByText(/테마를 저장하지 못했습니다/)).toBeTruthy());
  expect(themeNav().getByText("지주")).toBeTruthy();
  view2.client.clear();
  view2.unmount();

  const envEmpty = setupHeatmap({ revision: 50, themes: [] });
  const view3 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  fireEvent.click(await screen.findByRole("button", { name: "테마 직접 만들기" }));
  const emptyInput = screen.getByRole("textbox", { name: "새 테마 이름" });
  fireEvent.change(emptyInput, { target: { value: "신규" } });
  fireEvent.submit(emptyInput.closest("form")!);
  await waitFor(() => expect(envEmpty.getDoc().themes.map((t) => t.name)).toEqual(["신규"]));

  envEmpty.setDoc({ revision: 55, themes: [...envEmpty.getDoc().themes, { id: "ext", name: "타인추가", symbols: [] }] });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  });
  const addBox = await screen.findByRole("textbox", { name: "새 테마 이름" });
  fireEvent.change(addBox, { target: { value: "두번째" } });
  fireEvent.submit(addBox.closest("form")!);
  await waitFor(() => expect(envEmpty.getDoc().themes.map((t) => t.name)).toContain("타인추가"));
  expect(envEmpty.getDoc().themes.map((t) => t.name)).toContain("두번째");
  view3.client.clear();
});

test("/ 단축키로 종목·테마 검색창에 포커스·전체 선택하고, 입력창·수정자 키·다이얼로그·빈 상태에서는 무시하며 Esc로 비우거나 빠져나온다", async () => {
  setupHeatmap();
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  const chipRegion = await screen.findByRole("region", { name: "반도체 목록" });
  const searchInput = screen.getByRole("searchbox", { name: "종목·테마 검색" }) as HTMLInputElement;
  expect(document.activeElement).not.toBe(searchInput);

  for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }] as const) {
    const ev = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true, ...mod });
    window.dispatchEvent(ev);
    expect(document.activeElement).not.toBe(searchInput);
    expect(ev.defaultPrevented).toBe(false);
  }

  const slashEvent = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  window.dispatchEvent(slashEvent);
  expect(slashEvent.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(searchInput);

  fireEvent.change(searchInput, { target: { value: "삼성" } });
  fireEvent.keyDown(searchInput, { key: "Escape" });
  expect(searchInput.value).toBe("");
  expect(document.activeElement).toBe(searchInput);

  fireEvent.keyDown(searchInput, { key: "Escape" });
  expect(document.activeElement).not.toBe(searchInput);

  fireEvent.change(searchInput, { target: { value: "반도체" } });
  (document.activeElement as HTMLElement | null)?.blur?.();
  expect(document.activeElement).not.toBe(searchInput);

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(searchInput);
  expect(searchInput.selectionStart).toBe(0);
  expect(searchInput.selectionEnd).toBe("반도체".length);

  fireEvent.click(within(chipRegion).getByRole("button", { name: "반도체 종목 추가" }));
  const inlineInput = within(chipRegion).getByRole("searchbox", { name: "반도체 종목 검색" }) as HTMLInputElement;
  inlineInput.focus();
  const inlineSlash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  inlineInput.dispatchEvent(inlineSlash);
  expect(inlineSlash.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(inlineInput);

  inlineInput.blur();
  useSelectionStore.setState({ dialog: { kind: "search", purpose: "page" } });
  const dialogSlash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  window.dispatchEvent(dialogSlash);
  expect(dialogSlash.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(searchInput);
  useSelectionStore.setState({ dialog: null });

  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  await screen.findByRole("dialog", { name: "테마 추가" });
  const nameInput = screen.getByRole("textbox", { name: "새 테마 이름" });
  nameInput.blur();
  const popoverSlash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  window.dispatchEvent(popoverSlash);
  expect(popoverSlash.defaultPrevented).toBe(false);
  expect(document.activeElement).not.toBe(searchInput);
  client.clear();
});

test("테마가 비어 툴바 검색창을 쓸 수 없을 때 / 키를 눌러도 무시된다", async () => {
  setupHeatmap({ revision: 50, themes: [] });
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByText("테마가 없습니다");
  expect(screen.getByRole<HTMLInputElement>("searchbox", { name: "종목·테마 검색" }).disabled).toBe(true);
  const ev = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  window.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(false);
  client.clear();
});

const SAMPLE_CATALOG: HeatmapCatalog = {
  version: 12,
  updatedAtMs: Date.parse("2026-12-03T12:00:00+09:00"),
  themes: [
    { id: "t-semi", name: "반도체", symbols: ["005930", "000660"] },
    { id: "t-hold", name: "지주", symbols: ["028260"] },
    { id: "t-eco", name: "이차전지", symbols: ["086520"] },
  ],
};

const signIn = (accountId: string) => useAccountStore.setState({
  status: {
    state: "signed_in",
    provider: "google",
    accountId,
    signedInAt: 100,
    sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
  },
});

test("공용 모드 빈 화면은 카탈로그가 있을 때만 추천 카드를 보이고 전체 가져오기가 새 UUID로 저장된다", async () => {
  useServerModeStore.setState({ kind: "public" });
  signIn("acct-reader");
  const env = setupHeatmap({ revision: 0, themes: [] }, { catalog: SAMPLE_CATALOG });
  const view1 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  const reco = await screen.findByRole("group", { name: "서버 추천 테마" });
  expect(within(reco).getByText(/3개 · 종목 4 · 12월 3일 갱신/)).toBeTruthy();
  fireEvent.click(within(reco).getByRole("button", { name: "추천 테마 3개 모두 가져오기" }));

  await waitFor(() => expect(env.getDoc().themes.map((t) => t.name)).toEqual(["반도체", "지주", "이차전지"]));
  expect(env.getDoc().themes.map((t) => t.id)).not.toContain("t-semi");
  view1.client.clear();
  view1.unmount();

  const envV0 = setupHeatmap({ revision: 0, themes: [] }, { catalog: { version: 0, updatedAtMs: 0, themes: [] } });
  const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByText("테마가 없습니다");
  await waitFor(() => expect(envV0.catalogHits).toHaveLength(1));
  expect(screen.queryByRole("group", { name: "서버 추천 테마" })).toBeNull();
  view2.client.clear();
  view2.unmount();

  const envErr = setupHeatmap({ revision: 0, themes: [] }, { catalog: "error" });
  const view3 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByText("테마가 없습니다");
  await waitFor(() => expect(envErr.catalogHits).toHaveLength(1));
  expect(screen.queryByRole("group", { name: "서버 추천 테마" })).toBeNull();
  view3.client.clear();
});

test("로컬 모드에서는 서버 추천 카탈로그를 호출하지 않고 추천 카드·메뉴를 숨긴다", async () => {
  useServerModeStore.setState({ kind: "local" });
  const env = setupHeatmap({ revision: 0, themes: [] }, { catalog: SAMPLE_CATALOG });
  const view1 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByText("테마가 없습니다");
  expect(env.catalogHits).toEqual([]);
  expect(screen.queryByRole("group", { name: "서버 추천 테마" })).toBeNull();
  view1.client.clear();
  view1.unmount();

  const envNonEmpty = setupHeatmap(INITIAL_THEMES, { catalog: SAMPLE_CATALOG });
  const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByRole("region", { name: "반도체 목록" });
  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  const pop = await screen.findByRole("dialog", { name: "테마 추가" });
  expect(within(pop).queryByText("서버 추천 테마")).toBeNull();
  expect(envNonEmpty.catalogHits).toEqual([]);
  view2.client.clear();
});

test("공용 모드 사용 중 화면에서 테마 추가 팝오버의 서버 추천 가져오기가 대화상자를 열고 add-new를 적용한다", async () => {
  useServerModeStore.setState({ kind: "public" });
  signIn("acct-reader");
  const env = setupHeatmap(INITIAL_THEMES, { catalog: SAMPLE_CATALOG });
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  await screen.findByRole("region", { name: "반도체 목록" });
  await waitFor(() => expect(env.catalogHits).toHaveLength(1));

  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  const pop = await screen.findByRole("dialog", { name: "테마 추가" });
  fireEvent.click(within(pop).getByRole("button", { name: /서버에서 가져오기/ }));

  const dlg = await screen.findByRole("dialog", { name: "서버 추천 테마 가져오기" });
  expect(within(dlg).getAllByText(/이미 있음 · 건너뜀/)).toHaveLength(2);
  expect(within(dlg).getByText(/추가 1 · 갱신 0 · 건너뜀 2/)).toBeTruthy();

  fireEvent.click(within(dlg).getByRole("button", { name: "이차전지 종목 보기" }));
  expect(await within(dlg).findByText("에코프로")).toBeTruthy();

  fireEvent.click(within(dlg).getByRole("button", { name: "3개 가져오기" }));
  await waitFor(() => expect(env.getDoc().themes.map((t) => t.name)).toEqual(["반도체", "지주", "이차전지"]));
  client.clear();
});

test("갱신 점은 catalog.version > heatmapCatalogSeen일 때 보이고 대화상자를 열면 해제되며, 운영자 칸은 catalogEditor만 본다", async () => {
  useServerModeStore.setState({ kind: "public" });
  signIn("acct-op");
  useUiStore.setState((state) => ({ extra: { heatmapCatalogSeen: 10 }, revision: state.revision }));
  const env = setupHeatmap(INITIAL_THEMES, { catalog: SAMPLE_CATALOG });
  const view1 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });

  await screen.findByRole("region", { name: "반도체 목록" });
  const addBtn = screen.getByRole("button", { name: /^테마 추가$/ });
  await waitFor(() => expect(addBtn.getAttribute("data-catalog-updated")).toBe("true"));

  fireEvent.click(addBtn);
  const pop = await screen.findByRole("dialog", { name: "테마 추가" });
  expect(within(pop).getByText("12월 3일 갱신")).toBeTruthy();
  expect(within(pop).queryByText("운영자")).toBeNull();
  expect(within(pop).queryByRole("button", { name: /서버 공용 테마로 게시/ })).toBeNull();

  fireEvent.click(within(pop).getByRole("button", { name: /서버에서 가져오기/ }));
  await screen.findByRole("dialog", { name: "서버 추천 테마 가져오기" });
  expect(useUiStore.getState().extra.heatmapCatalogSeen).toBe(12);
  expect(addBtn.getAttribute("data-catalog-updated")).toBeNull();
  view1.client.clear();
  view1.unmount();

  useSessionCapabilitiesStore.setState({ catalogEditor: true, accountId: "acct-op" });
  const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByRole("region", { name: "반도체 목록" });
  await waitFor(() => expect(env.catalogHits.length).toBeGreaterThanOrEqual(2));

  fireEvent.click(screen.getByRole("button", { name: /^테마 추가$/ }));
  const opPop = await screen.findByRole("dialog", { name: "테마 추가" });
  expect(within(opPop).getByText("운영자")).toBeTruthy();
  fireEvent.click(within(opPop).getByRole("button", { name: /서버 공용 테마로 게시/ }));
  const pubDlg = await screen.findByRole("dialog", { name: "서버 공용 테마로 게시" });
  expect(within(pubDlg).getByRole("button", { name: "v13으로 게시" })).toBeTruthy();
  view2.client.clear();
});

test("히트맵 페이지는 heatmap tier로 종목을 lease하고 확대 시 확대된 테마 종목만 lease한다", async () => {
  setupHeatmap(INITIAL_THEMES);
  const leaseSpy = vi.spyOn(quoteBook, "lease");
  try {
    const view1 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
    await screen.findByRole("region", { name: "반도체 목록" });
    await waitFor(() => {
      expect(leaseSpy).toHaveBeenCalledWith(["005930", "000660", "028260", "086520"], { tier: "heatmap" });
    });
    view1.client.clear();
    view1.unmount();

    leaseSpy.mockClear();
    const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?zoom=chips" });
    await waitFor(() => {
      expect(leaseSpy).toHaveBeenCalledWith(["005930", "000660"], { tier: "heatmap" });
    });
    view2.client.clear();
  } finally {
    leaseSpy.mockRestore();
  }
});

test("관심종목 가져오기는 모든 목록의 그룹을 모으고 겹치는 이름은 목록 이름으로 구분한다", async () => {
  const env = setupHeatmap({ revision: 10, themes: [] });
  useWatchlistStore.getState().load(
    [
      {
        id: "l1",
        name: "기본",
        symbols: ["005930"],
        groups: [{ id: "g1", name: "반도체", symbols: ["005930"] }],
      },
      {
        id: "l2",
        name: "스윙",
        symbols: ["000660", "035420"],
        groups: [
          { id: "g2", name: "반도체", symbols: ["000660"] },
          { id: "g3", name: "플랫폼", symbols: ["035420"] },
        ],
      },
    ],
    2,
  );
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  fireEvent.click(await screen.findByRole("button", { name: "관심종목에서 가져오기" }));
  const panel = screen.getByRole("group", { name: "관심종목에서 가져오기" });
  fireEvent.click(within(panel).getByRole("button", { name: /^모두/ }));
  await waitFor(() => {
    expect(env.getDoc().themes.map((theme) => theme.name)).toEqual(["기본 · 반도체", "스윙 · 반도체", "플랫폼"]);
  });
  client.clear();
});
