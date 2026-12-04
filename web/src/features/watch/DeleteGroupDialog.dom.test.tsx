// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useWatchlistStore } from "../../stores/watchlist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { DeleteGroupDialog } from "./DeleteGroupDialog";

resetDomAfterEach();

const LIST: Watchlist = {
  id: "L1",
  name: "목록",
  symbols: ["005930", "000660", "035420"],
  groups: [
    { id: "G1", name: "하나", symbols: ["005930"] },
    { id: "G2", name: "둘", symbols: ["000660"] },
    { id: "G3", name: "셋", symbols: ["035420"] },
  ],
};

beforeEach(() => useWatchlistStore.getState().load([LIST], 1));

test("대상 그룹이 대화상자가 열린 동안 사라지면 남은 그룹으로 옮기고 지워 종목을 잃지 않는다", () => {
  const group = LIST.groups[1]!;
  const view = renderWithProviders(<DeleteGroupDialog list={LIST} group={group} onClose={() => {}} />);
  expect((screen.getByLabelText("옮길 그룹") as HTMLSelectElement).value).toBe("G1");

  const afterTargetGone: Watchlist = { ...LIST, symbols: ["000660", "035420"], groups: [LIST.groups[1]!, LIST.groups[2]!] };
  useWatchlistStore.getState().load([afterTargetGone], 2);
  view.rerender(<DeleteGroupDialog list={afterTargetGone} group={group} onClose={() => {}} />);
  expect((screen.getByLabelText("옮길 그룹") as HTMLSelectElement).value).toBe("G3");

  fireEvent.click(screen.getByRole("button", { name: "그룹 지우기" }));

  const stored = useWatchlistStore.getState().lists[0]!;
  expect(stored.symbols).toContain("000660");
  expect(stored.groups.map((g) => g.id)).toEqual(["G3"]);
  expect(stored.groups[0]!.symbols).toContain("000660");
});
