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
import { SEATS_PER_KEY, watchlistAtCapNotice, watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { SearchDialog } from "../search/SearchDialog";
import { WatchPanel } from "./Watchlist";

function seedWatchlist(list: Watchlist, collapsedWatchGroups: string[] = []) {
  useWatchlistStore.getState().load([list], 10);
  useUiStore.setState((s) => ({
    ...s,
    prefs: { ...DEFAULT_UI_PREFS, activeWatchlistId: list.id, collapsedWatchGroups },
  }));
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => {
    if (String(input).startsWith("/api/quotes")) return Response.json([]);
    return Response.json({});
  }));
  useSelectionStore.setState({ dialog: null, activeCell: windowId("cell-0"), toasts: [], toast: null, putTarget: null });
});

resetDomAfterEach();

test("단일 그룹 목록은 머리를 숨기고 접힘 상태여도 종목 줄을 보인다. 그룹이 2개면 머리 2개를 보인다", () => {
  seedWatchlist(
    {
      id: "L",
      name: "기본",
      symbols: ["005930", "000660"],
      groups: [{ id: "g1", name: "기본", symbols: ["005930", "000660"] }],
    },
    ["g1"],
  );
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);
  expect(screen.queryAllByRole("button", { name: /그룹 메뉴$/ })).toHaveLength(0);
  expect(document.querySelectorAll('li[data-code="005930"]')).toHaveLength(1);
  expect(document.querySelectorAll('li[data-code="000660"]')).toHaveLength(1);

  act(() => {
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: ["005930", "000660"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930"] },
        { id: "g2", name: "2차전지", symbols: ["000660"] },
      ],
    });
  });
  expect(screen.getAllByRole("button", { name: /그룹 메뉴$/ })).toHaveLength(2);
});

test("피커에는 그룹 없음 항목이 없고 마지막 체크에 끄면 목록에서 빠짐 힌트가 있다", async () => {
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

  const row = document.querySelector<HTMLElement>('[data-watch-group="g1"] li[data-code="005930"] [data-main]')!;
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: "그룹에 추가" }));

  const menu = await screen.findByRole("menu", { name: /그룹에 추가$/ });
  expect(menu.textContent).not.toContain("그룹 없음");
  const semiCheck = screen.getByRole("menuitemcheckbox", { name: /반도체/ });
  expect(semiCheck.textContent).toContain("끄면 목록에서 빠짐");
});

test("그룹 메뉴에 그룹 풀기가 없고 그룹 지우기 대화상자에서 옮기고 지우기·종목도 지우기가 동작한다", async () => {
  act(() => {
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: ["005930", "000660", "035420"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
        { id: "g2", name: "AI", symbols: ["000660", "035420"] },
      ],
    });
  });
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  fireEvent.click(screen.getByRole("button", { name: "AI 그룹 메뉴" }));
  expect(screen.queryByRole("menuitem", { name: "그룹 풀기" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "그룹 지우기…" }));

  const dialog = await screen.findByRole("dialog");
  const moveRadio = dialog.querySelector<HTMLInputElement>('input[type="radio"][value="move"]')!;
  const dropRadio = dialog.querySelector<HTMLInputElement>('input[type="radio"][value="drop"]')!;
  expect(moveRadio.checked).toBe(true);
  expect(dropRadio.checked).toBe(false);
  expect(dialog.textContent).toContain("1종목이 목록에서 빠지고 1종목은 다른 그룹에 남습니다");

  fireEvent.click(screen.getByRole("button", { name: "그룹 지우기" }));
  const afterMove = useWatchlistStore.getState().lists[0]!;
  expect(afterMove.symbols).toEqual(["005930", "000660", "035420"]);
  expect(afterMove.groups).toEqual([{ id: "g1", name: "반도체", symbols: ["005930", "000660", "035420"] }]);

  act(() => {
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: ["005930", "000660", "035420"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
        { id: "g2", name: "AI", symbols: ["000660", "035420"] },
      ],
    });
  });
  fireEvent.click(screen.getByRole("button", { name: "AI 그룹 메뉴" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "그룹 지우기…" }));
  const dialog2 = await screen.findByRole("dialog");
  fireEvent.click(dialog2.querySelector<HTMLInputElement>('input[type="radio"][value="drop"]')!);
  fireEvent.click(screen.getByRole("button", { name: "그룹 지우기" }));

  const afterDrop = useWatchlistStore.getState().lists[0]!;
  expect(afterDrop.symbols).toEqual(["005930", "000660"]);
  expect(afterDrop.groups).toEqual([{ id: "g1", name: "반도체", symbols: ["005930", "000660"] }]);
});

test("넣을 곳 알약은 그룹이 1개면 목록 이름을 보이고 2개 이상이면 첫 그룹을 기본으로 고른다", async () => {
  seedWatchlist({
    id: "L",
    name: "단타목록",
    symbols: [],
    groups: [{ id: "g1", name: "기본", symbols: [] }],
  });
  useSelectionStore.getState().openSearch("watch", { listId: "L", groupId: "g1" });
  renderWithProviders(<SearchDialog />);
  expect(screen.getByRole("button", { name: "넣을 곳: 단타목록" })).toBeTruthy();

  act(() => {
    useSelectionStore.setState({ putTarget: null });
    seedWatchlist({
      id: "L",
      name: "단타목록",
      symbols: ["005930"],
      groups: [
        { id: "g1", name: "반도체", symbols: ["005930"] },
        { id: "g2", name: "2차전지", symbols: [] },
      ],
    });
    useSelectionStore.getState().openSearch("watch");
  });
  expect(screen.getByRole("button", { name: "넣을 곳: 반도체" })).toBeTruthy();
});

test("다른 목록에 복사·옮기기는 대상 목록에 그룹이 2개 이상이면 그룹 선택 하위 메뉴를 연다", async () => {
  useWatchlistStore.getState().load(
    [
      {
        id: "L1",
        name: "기본",
        symbols: ["005930"],
        groups: [{ id: "g1", name: "기본", symbols: ["005930"] }],
      },
      {
        id: "L2",
        name: "목표",
        symbols: ["000660"],
        groups: [
          { id: "t1", name: "선도", symbols: ["000660"] },
          { id: "t2", name: "관찰", symbols: [] },
        ],
      },
    ],
    10,
  );
  useUiStore.setState((s) => ({
    ...s,
    prefs: { ...DEFAULT_UI_PREFS, activeWatchlistId: "L1", collapsedWatchGroups: [] },
  }));
  renderWithProviders(<WatchPanel id={windowId("watch-1")} />);

  const row = document.querySelector<HTMLElement>('li[data-code="005930"] [data-main]')!;
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: "다른 목록에 복사" }));

  const transferMenu = await screen.findByRole("menu", { name: /다른 목록으로$/ });
  const copyTargets = Array.from(transferMenu.querySelectorAll('[role="menuitem"]'));
  fireEvent.click(copyTargets[1]!);

  const groupMenu = await screen.findByRole("menu", { name: /목표 그룹 선택$/ });
  expect(groupMenu.textContent).toContain("목표 · 복사할 그룹");
  fireEvent.click(screen.getByRole("menuitem", { name: /^관찰/ }));

  const target = useWatchlistStore.getState().lists.find((l) => l.id === "L2")!;
  expect(target.groups).toEqual([
    { id: "t1", name: "선도", symbols: ["000660"] },
    { id: "t2", name: "관찰", symbols: ["005930"] },
  ]);
});

test("키 수가 줄어 기존 관심종목이 한도를 넘으면 종목을 지우지 않고 한도 표시와 안내를 보인다", async () => {
  const symbols205 = Array.from({ length: SEATS_PER_KEY + 7 }, (_, i) => String(100000 + i));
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
  expect(screen.getByTestId("watchlist-cap").textContent).toBe(`${symbols205.length} / ${SEATS_PER_KEY * 2}종목`);
  expect(screen.queryByTestId("watchlist-over-cap")).toBeNull();

  act(() => {
    presence.receiveKeys([{ id: k1, broker: "kiwoom", alias: "주계좌" }]);
  });

  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(symbols205.length);
  expect(screen.getByTestId("watchlist-cap").textContent).toBe(`${symbols205.length} / ${SEATS_PER_KEY}종목`);
  expect(screen.getByTestId("watchlist-over-cap").textContent).toBe(watchlistOverCapNotice(SEATS_PER_KEY));

  fireEvent.click(screen.getByRole("button", { name: "관심종목 목록: 기본" }));
  const duplicateItem = await screen.findByRole("menuitem", { name: "복제" });
  expect(duplicateItem.hasAttribute("disabled")).toBe(true);
});

test("관심종목 추가 검색 대화상자는 한도 도달·초과 시 상태 안내를 보인다", () => {
  const symbols198 = Array.from({ length: SEATS_PER_KEY }, (_, i) => String(100000 + i));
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
    symbols: symbols198,
    groups: [{ id: "g1", name: "기본", symbols: symbols198 }],
  });
  useSelectionStore.getState().openSearch("watch", { listId: "L", groupId: "g1" });
  renderWithProviders(<SearchDialog />);
  expect(screen.getByTestId("search-watch-cap-notice").textContent).toBe(watchlistAtCapNotice(SEATS_PER_KEY));

  act(() => {
    const symbols200 = [...symbols198, "900001", "900002"];
    seedWatchlist({
      id: "L",
      name: "기본",
      symbols: symbols200,
      groups: [{ id: "g1", name: "기본", symbols: symbols200 }],
    });
  });
  expect(screen.getByTestId("search-watch-cap-notice").textContent).toBe(watchlistOverCapNotice(SEATS_PER_KEY));
});
