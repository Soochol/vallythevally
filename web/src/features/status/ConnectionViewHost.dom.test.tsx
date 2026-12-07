// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useRealtimeStore } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { SERVER_DOWN_RED_AFTER_SECONDS } from "./connectionView";
import { ConnectionIndicator, useConnectionView } from "./ConnectionIndicator";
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

const NO_SOURCE_LINK: KiwoomLinkStatus = {
  environment: "real", keySource: "none", appKeyTail: null, credentialId: null, state: "noKey", problem: null, message: "서버 문장", retryAt: null, needsAcknowledgement: false,
  step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, registeredIp: null, atStart: null,
};

function StatusLine() {
  return (
    <>
      <ConnectionViewHost />
      <ConnectionIndicator view={useConnectionView()} />
    </>
  );
}

test("시세 공급원을 모를 때 상태 줄은 증권사 이름 대신 중립 문구를 쓴다", () => {
  useKiwoomLinkStore.setState({ status: NO_SOURCE_LINK, kiwoom: NO_SOURCE_LINK, source: null });
  const view = render(<StatusLine />);
  expect(view.getByRole("status").textContent).toContain("증권사 키가 없습니다: 시스템 설정에서 넣으세요");
  expect(view.getByTitle("증권사 연결 설정 열기")).toBeTruthy();
  const disconnected: KiwoomLinkStatus = { ...NO_SOURCE_LINK, keySource: "file", state: "disconnected" };
  act(() => useKiwoomLinkStore.setState({ status: disconnected, kiwoom: disconnected }));
  expect(view.getByRole("button", { name: "증권사에 연결" })).toBeTruthy();
  expect(view.container.textContent).not.toContain("키움");
  useKiwoomLinkStore.setState({ status: null, kiwoom: null, source: null });
});
