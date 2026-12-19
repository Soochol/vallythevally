// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { createElement, createRef } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { symbolMembershipHint, WatchGroupPickerMenu } from "./WatchGroupPickerMenu";
import { WatchRowTransferMenu } from "./WatchRowTransferMenu";

const LISTS: readonly Watchlist[] = [
  {
    id: "base",
    name: "기본",
    symbols: ["005930", "000660"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "메모묶음", symbols: ["000660"] },
    ],
  },
  {
    id: "swing",
    name: "스윙",
    symbols: ["000660", "035420"],
    groups: [{ id: "g3", name: "주도주", symbols: ["000660", "035420"] }],
  },
];

beforeEach(() => {
  installDomShims();
  useWatchlistStore.getState().load(LISTS, 1);
  useSelectionStore.setState({ toast: null, toasts: [] });
});

resetDomAfterEach();

test("소속 힌트는 메모 이름이 아니라 목록 이름과 개수를 요약한다", () => {
  expect(symbolMembershipHint(LISTS, "005930")).toBe("기본 ▸");
  expect(symbolMembershipHint(LISTS, "000660")).toBe("기본 외 1 ▸");
  expect(symbolMembershipHint(LISTS, "035420")).toBe("스윙 ▸");
  expect(symbolMembershipHint(LISTS, "999999")).toBe("▸");
});

test("피커 메뉴에는 목록 이름만 보이고 메모 묶음은 보이지 않으며 목록 토글이 동작한다", () => {
  const root = createRef<HTMLDivElement>();
  render(
    createElement(
      "div",
      { ref: root },
      createElement(WatchGroupPickerMenu, {
        code: "005930",
        name: "삼성전자",
        label: "삼성전자 관심종목에 넣기",
        root,
        onClose: () => {},
      }),
    ),
  );

  expect(screen.getByRole("menuitemcheckbox", { name: /^기본/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("menuitemcheckbox", { name: /^스윙/ }).getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText("반도체")).toBeNull();
  expect(screen.queryByText("메모묶음")).toBeNull();
  expect(screen.queryByText("주도주")).toBeNull();

  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /^스윙/ }));
  expect(useWatchlistStore.getState().lists.find((list) => list.id === "swing")?.symbols).toContain("005930");
});

test("WatchGroupPickerMenu는 Escape에 뒤로 대신 닫기를 호출하고 WatchRowTransferMenu는 뒤로를 호출한다", () => {
  const root = createRef<HTMLDivElement>();
  const onBack = vi.fn();
  const onClose = vi.fn();
  const { unmount } = render(
    createElement(
      "div",
      { ref: root },
      createElement(WatchGroupPickerMenu, {
        code: "005930",
        name: "삼성전자",
        label: "삼성전자 관심종목에 넣기",
        root,
        onBack,
        onClose,
      }),
    ),
  );
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onBack).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledWith(true);
  unmount();

  onBack.mockReset();
  onClose.mockReset();
  render(
    createElement(
      "div",
      { ref: root },
      createElement(WatchRowTransferMenu, {
        fromListId: "swing",
        row: { code: "000660", groupId: "g3" },
        name: "SK하이닉스",
        how: "move",
        root,
        onBack,
        onClose,
      }),
    ),
  );
  const items = screen.getAllByRole("menuitem");
  expect(items.map((el) => el.textContent)).toEqual(["스윙지금 목록", "기본이미 있음 · 여기서 빠짐"]);
  expect(items[0]!.hasAttribute("disabled")).toBe(true);
  expect(items[1]!.hasAttribute("disabled")).toBe(false);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});
