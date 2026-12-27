// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { usePersistStore } from "../../stores/persist";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { WhaleProgramGroups } from "./WhaleProgramGroups";
import { WhaleSection } from "./WhaleSection";

vi.mock("./usePhoneWhaleStream", () => ({
  usePhoneWhaleStream: () => ({
    snapshot: {
      events: [{ id: 1, at: 1_794_186_000, symbol: "005930", side: "buy", price: 70_000, quantity: 200, amountWon: 14_000_000 }],
      summaries: new Map(),
      availability: "ready",
      initialized: true,
    },
    frozen: false,
    pressing: false,
    heldCount: 0,
    onPressStart: () => {},
    toggleManualPause: () => {},
  }),
}));

resetDomAfterEach();

test("수급 비교 카드는 읽지 못한 관심종목을 비었다고 하지 않는다", () => {
  usePersistStore.setState({ phase: { kind: "ready" } });
  renderWithProviders(<WhaleProgramGroups items={[]} hasWatchlist={false} onSelectSymbol={() => {}} />);
  expect(screen.getByText("관심종목이 비어 있습니다")).toBeTruthy();

  act(() => usePersistStore.getState().setPhase({ kind: "offline", message: "" }));
  expect(screen.getByText("관심종목을 불러오지 못했습니다")).toBeTruthy();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
  expect(screen.queryByText("관심종목이 비어 있습니다")).toBeNull();
});

test("내 종목 고래 체결은 읽지 못한 관심종목을 체결이 없다고 하지 않는다", () => {
  usePersistStore.setState({ phase: { kind: "offline", message: "" } });
  renderWithProviders(<WhaleSection live={false} onOpenStock={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "내 종목" }));
  expect(screen.queryByText("내 종목의 고래 체결이 없습니다")).toBeNull();
  expect(screen.getByTestId("flow-whale-show-all")).toBeTruthy();
});
