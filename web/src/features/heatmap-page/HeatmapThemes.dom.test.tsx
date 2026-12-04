// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { HeatmapBoard } from "../../api/generated/HeatmapBoard";
import type { HeatmapTheme } from "../../api/generated/HeatmapTheme";
import type { HeatmapThemes } from "../../api/generated/HeatmapThemes";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { HeatmapPage } from "./HeatmapPage";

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

function setupHeatmap(initial: HeatmapThemes = INITIAL_THEMES, options: { rejectPut?: boolean } = {}) {
  let doc: HeatmapThemes = structuredClone(initial);
  const puts: HeatmapThemes[] = [];
  const api = stubFetch(({ method, pathname, url, json }) => {
    if (pathname === "/api/heatmap/board") return { body: boardFrom(doc) };
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/heatmap/themes") {
      if (method === "PUT") {
        const body = json() as HeatmapThemes;
        puts.push(body);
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
          { code: "086520", name: "에코프로", market: "kosdaq", listed: true, kind: "stock" },
          { code: "001", name: "코스피 지수", market: "kospi", listed: true, kind: "index" },
        ].filter((s) => s.name.includes(q) || s.code.includes(q)),
      };
    }
    return { body: {} };
  });

  return { api, puts, getDoc: () => doc, setDoc: (next: HeatmapThemes) => { doc = next; } };
}

beforeEach(() => {
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
  useWatchlistStore.setState({
    revision: 10,
    lists: [{
      id: "L",
      name: "히트맵용",
      symbols: ["005930", "028260"],
      groups: [{ id: "g1", name: "반도체", symbols: ["005930"] }, { id: "g2", name: "조선", symbols: ["028260"] }],
    }],
  });
});

resetDomAfterEach();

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

  const chipRegion = screen.getByRole("region", { name: "반도체 목록" });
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

  const holding = screen.getByRole("region", { name: "지주 목록" });
  fireEvent.click(within(holding).getByRole("button", { name: /^지주 지우기$/ }));
  fireEvent.click(within(holding).getByRole("button", { name: "지주 지우기 확인" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "지주 목록" })).toBeNull());

  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(await screen.findByRole("region", { name: "지주 목록" })).toBeTruthy();
  client.clear();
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
  expect(stickyHead!.querySelector(".hm-overview-chips")).toBeTruthy();
  expect(stickyHead!.querySelector(".hm-toolbar")).toBeTruthy();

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

  fireEvent.click(within(pop).getByRole("button", { name: /히트맵용/ }));
  await waitFor(() => expect(env.getDoc().themes.map((t) => t.name)).toEqual(["가득", "반도체", "조선"]));
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(2);
  view1.client.clear();
  view1.unmount();

  setupHeatmap(INITIAL_THEMES, { rejectPut: true });
  const view2 = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  const holding = await screen.findByRole("region", { name: "지주 목록" });
  fireEvent.click(within(holding).getByRole("button", { name: /^지주 지우기$/ }));
  fireEvent.click(within(holding).getByRole("button", { name: "지주 지우기 확인" }));
  await waitFor(() => expect(screen.getByText(/테마를 저장하지 못했습니다/)).toBeTruthy());
  expect(screen.getByRole("region", { name: "지주 목록" })).toBeTruthy();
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

test("테마가 비어 툴바 검색창이 없을 때 / 키를 눌러도 무시된다", async () => {
  setupHeatmap({ revision: 50, themes: [] });
  const { client } = renderWithProviders(<HeatmapPage />, { route: "/heatmap?view=list" });
  await screen.findByText("테마가 없습니다");
  expect(screen.queryByRole("searchbox", { name: "종목·테마 검색" })).toBeNull();
  const ev = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  window.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(false);
  client.clear();
});
