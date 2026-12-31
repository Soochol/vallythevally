// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useServerModeStore } from "../../api/serverMode";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { WATCH_SYMBOLS_PER_KEY, watchlistAtCapNotice, watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { SearchDialog } from "../search/SearchDialog";
import { WatchPanel } from "./Watchlist";

function seedWatchlist(list: Watchlist) {
  useWatchlistStore.getState().load([list], 10);
  useUiStore.setState((s) => ({
    ...s,
    prefs: { ...DEFAULT_UI_PREFS },
  }));
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    if (String(input).startsWith("/api/quotes")) return Response.json([]);
    if (String(input).startsWith("/api/watch/day")) return Response.json({ date: null, cellMinutes: 5, lines: [] });
    return Response.json({});
  }));
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null, putTarget: null });
});

resetDomAfterEach();

test("메모가 없는 묶음은 줄 없이 종목만 보이고, 글자가 있는 메모는 줄로 보인다", () => {
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: ["005930", "000660"],
    groups: [{ id: "g1", name: "", symbols: ["005930", "000660"] }],
  });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);
  expect(document.querySelectorAll("[data-memo]")).toHaveLength(0);
  expect(document.querySelectorAll('li[data-code="005930"]')).toHaveLength(1);
  expect(document.querySelectorAll('li[data-code="000660"]')).toHaveLength(1);

  act(() => {
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: ["005930", "000660"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930"] },
        { id: "g2", name: "관찰", symbols: ["000660"] },
      ],
    });
  });
  expect([...document.querySelectorAll("[data-memo]")].map((line) => line.getAttribute("aria-label"))).toEqual(["메모 반도체", "메모 관찰"]);
});

test("두 자리에 있는 종목은 여기서만 빼거나 모든 자리에서 뺀다", () => {
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: ["005930", "000660"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g2", name: "AI", symbols: ["000660"] },
    ],
  });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);
  const openMenu = (code: string, groupId = "g1") => fireEvent.contextMenu(document.querySelector<HTMLElement>(`[data-watch-group="${groupId}"] li[data-code="${code}"] [data-main]`)!);

  openMenu("005930");
  expect(screen.queryByRole("menuitem", { name: /^여기서만 빼기/ })).toBeNull();
  openMenu("000660");
  fireEvent.click(screen.getByRole("menuitem", { name: /^여기서만 빼기/ }));
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.symbols)).toEqual([["005930"], ["000660"]]);
  act(() => { useWatchlistStore.getState().put("L", "000660", "g1"); });
  openMenu("000660", "g2");
  fireEvent.click(screen.getByRole("menuitem", { name: /^빼기/ }));
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["005930"]);
});


test("넣을 곳 알약은 메모와 상관없이 대상 목록 이름을 보인다", async () => {
  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: [],
    groups: [{ id: "g1", name: "", symbols: [] }],
  });
  useSelectionStore.getState().openSearch("watch", { listId: "L", groupId: "g1" });
  renderWithProviders(<SearchDialog />);
  expect(screen.getByRole("button", { name: "넣을 곳: 기본" })).toBeTruthy();

  act(() => {
    useSelectionStore.setState({ putTarget: null });
    seedWatchlist({
      id: "L",
      name: "주도주",
      symbols: ["005930"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930"] },
        { id: "g2", name: "2차전지", symbols: [] },
      ],
    });
    useSelectionStore.getState().openSearch("watch");
  });
  expect(screen.getByRole("button", { name: "넣을 곳: 주도주" })).toBeTruthy();
});

test("키 수가 줄어 기존 관심종목이 한도를 넘으면 종목을 지우지 않고 한도 표시와 안내를 보인다", async () => {
  const symbols205 = Array.from({ length: WATCH_SYMBOLS_PER_KEY + 7 }, (_, i) => String(100000 + i));
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("ready");
  const k1 = "A".repeat(43);
  const k2 = "B".repeat(43);
  presence.receiveKeys([
    { id: k1, broker: "kiwoom", alias: "주계좌" },
    { id: k2, broker: "kiwoom", alias: "보조" },
  ]);
  presence.receiveEvent({ type: "key", key: k1, view: { type: "ready" } });
  presence.receiveEvent({ type: "key", key: k2, view: { type: "ready" } });
  presence.setOwner(k1, "owned");
  presence.setOwner(k2, "owned");

  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: symbols205,
    groups: [{ id: "g1", name: "기본", symbols: symbols205 }],
  });

  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);
  expect(screen.getByTestId("watchlist-cap").textContent).toBe(`${symbols205.length} / ${WATCH_SYMBOLS_PER_KEY * 2}종목`);
  expect(screen.queryByTestId("watchlist-over-cap")).toBeNull();

  act(() => {
    presence.receiveKeys([{ id: k1, broker: "kiwoom", alias: "주계좌" }]);
  });

  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(symbols205.length);
  expect(screen.getByTestId("watchlist-cap").textContent).toBe(`${symbols205.length} / ${WATCH_SYMBOLS_PER_KEY}종목`);
  expect(screen.getByTestId("watchlist-over-cap").textContent).toBe(watchlistOverCapNotice(WATCH_SYMBOLS_PER_KEY));
});

test("관심종목 추가 검색 대화상자는 한도 도달·초과 시 상태 안내를 보인다", () => {
  const atCap = Array.from({ length: WATCH_SYMBOLS_PER_KEY }, (_, i) => String(100000 + i));
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("ready");
  const k1 = "A".repeat(43);
  presence.receiveKeys([{ id: k1, broker: "kiwoom", alias: "주계좌" }]);
  presence.receiveEvent({ type: "key", key: k1, view: { type: "ready" } });
  presence.setOwner(k1, "owned");

  seedWatchlist({
    id: "L",
    name: "기본",
    symbols: atCap,
    groups: [{ id: "g1", name: "기본", symbols: atCap }],
  });
  useSelectionStore.getState().openSearch("watch", { listId: "L", groupId: "g1" });
  renderWithProviders(<SearchDialog />);
  expect(screen.getByTestId("search-watch-cap-notice").textContent).toBe(watchlistAtCapNotice(WATCH_SYMBOLS_PER_KEY));

  act(() => {
    const overCap = [...atCap, "900001", "900002"];
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: overCap,
      groups: [{ id: "g1", name: "기본", symbols: overCap }],
    });
  });
  expect(screen.getByTestId("search-watch-cap-notice").textContent).toBe(watchlistOverCapNotice(WATCH_SYMBOLS_PER_KEY));
});
