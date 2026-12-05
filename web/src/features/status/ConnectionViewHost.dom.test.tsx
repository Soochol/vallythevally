// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRealtimeStore } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { SERVER_DOWN_RED_AFTER_SECONDS } from "./connectionView";
import { useConnectionView } from "./ConnectionIndicator";
import { ConnectionViewHost } from "./ConnectionViewHost";
import { useConnectionViewStore } from "./connectionViewStore";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  useServerClock.setState({ serverTimeOrigin: null });
  useRealtimeStore.setState({ connection: { socket: "open", status: { realtime: "live", since: 1_762_900_000, backfilling: false } } });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  useConnectionViewStore.setState({ view: { tone: "gray", pulse: null, recovered: false, text: "", action: null } });
});

const seen: string[] = [];
function Probe({ name }: { name: string }) {
  const view = useConnectionView();
  seen.push(`${name}:${view.tone}`);
  return <span data-testid={name} data-tone={view.tone} />;
}

function Shell() {
  const [probeKey, setProbeKey] = useState(0);
  return (
    <>
      <ConnectionViewHost />
      <Probe name="banner" />
      <Probe key={probeKey} name="title" />
      <button type="button" data-testid="remount" onClick={() => setProbeKey((key) => key + 1)} />
    </>
  );
}

test("서버가 끊긴 지 10초가 지난 뒤 표시 하나가 다시 마운트돼도 모든 표시가 같은 위험색을 본다", () => {
  const { getByTestId } = render(<Shell />);
  expect(getByTestId("banner").dataset.tone).toBe("mint");
  act(() => useRealtimeStore.setState({ connection: { socket: "closed" } }));
  expect(getByTestId("banner").dataset.tone).toBe("amber");
  act(() => vi.advanceTimersByTime(SERVER_DOWN_RED_AFTER_SECONDS * 1000 + 1000));
  expect(getByTestId("banner").dataset.tone).toBe("red");
  act(() => getByTestId("remount").click());
  expect(getByTestId("title").dataset.tone).toBe("red");
  expect(getByTestId("banner").dataset.tone).toBe("red");
});
