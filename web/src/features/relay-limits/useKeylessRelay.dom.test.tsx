// @vitest-environment happy-dom
import { act, screen } from "@testing-library/react";
import { beforeAll, expect, test, vi } from "vitest";
import type { GatewayLink } from "../../gateway/protocol";
import { useServerModeStore } from "../../public-mode/serverMode";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useKeyPresenceStore } from "../../stores/keyPresence";

const gateway = vi.hoisted(() => ({ emit: (_link: GatewayLink) => {} }));

vi.mock("../../gateway/start", () => ({
  gatewayRuntime: () => ({
    client: {
      watchLink: (listener: (view: { link: GatewayLink }) => void) => {
        gateway.emit = (link) => listener({ link });
        listener({ link: "closed" });
        return () => {};
      },
    },
  }),
}));

resetDomAfterEach();

beforeAll(() => {
  const meta = document.createElement("meta");
  meta.name = "tikk-rt-feed";
  meta.content = "wss://rt.example.test/v1/feed";
  document.head.append(meta);
});

test("공개 모드에서 허브가 켜져 있고 연결된 키가 없을 때만 키 없는 사용자다", async () => {
  const { useKeylessRelay } = await import("./useKeylessRelay");
  function Probe() {
    return <span data-testid="probe">{useKeylessRelay() ? "keyless" : "keyed"}</span>;
  }
  useServerModeStore.setState({ kind: "local" });
  const view = renderWithProviders(<Probe />);
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => useServerModeStore.setState({ kind: "public" }));
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => gateway.emit("no_keys"));
  expect(screen.getByTestId("probe").textContent).toBe("keyless");

  act(() => gateway.emit("open"));
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => gateway.emit("backoff"));
  expect(screen.getByTestId("probe").textContent).toBe("keyed");

  act(() => gateway.emit("no_keys"));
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
