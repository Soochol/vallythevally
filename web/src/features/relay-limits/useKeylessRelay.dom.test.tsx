// @vitest-environment happy-dom
import { act, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useKeylessRelay } from "./useKeylessRelay";

resetDomAfterEach();

vi.mock("../../feed/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../feed/config")>()),
  readFeedHubUrl: () => "wss://rt.example.test/v1/feed",
}));

test("공개 모드에서 허브가 켜져 있고 연결된 키가 없을 때만 키 없는 사용자다", () => {
  function Probe() {
    return <span data-testid="probe">{useKeylessRelay() ? "keyless" : "keyed"}</span>;
  }
  useServerModeStore.setState({ kind: "local" });
  const view = renderWithProviders(<Probe />);
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => useServerModeStore.setState({ kind: "public" }));
  expect(screen.getByTestId("probe").textContent).toBe("keyless");

  const id = "A".repeat(43);
  act(() => {
    const store = useKeyPresenceStore.getState();
    store.setEngine("ready");
    store.receiveKeys([{ id, broker: "kiwoom", alias: "주계좌" }]);
    store.receiveEvent({ type: "key", key: id, view: { type: "ready" } });
    store.setOwner(id, "owned");
  });
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => useKeyPresenceStore.getState().setEngine("off"));
  expect(screen.getByTestId("probe").textContent).toBe("keyless");
  act(() => useServerModeStore.setState({ kind: "local" }));
  expect(screen.getByTestId("probe").textContent).toBe("keyed");
  view.unmount();
});
