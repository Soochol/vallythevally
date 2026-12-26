import { afterEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../api/serverMode";
import { windowId } from "../layout/kinds";
import { usePersistStore } from "./persist";
import { marketSocket, startRealtime, startVisitorRealtime } from "./realtime";
import { useReplayStore } from "./replay";

const hubs = vi.hoisted(() => {
  const fake = () => ({
    close: vi.fn(),
    open: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    batch: (run: () => void) => run(),
    watchLink: vi.fn(() => () => {}),
  });
  return { member: fake(), visitor: fake() };
});

vi.mock("../feed/config", async (original) => ({ ...(await original<typeof import("../feed/config")>()), readFeedHubUrl: () => "wss://rt.example/v1/feed" }));
vi.mock("../feed/start", async (original) => ({
  ...(await original<typeof import("../feed/start")>()),
  startHubFeed: () => hubs.member,
  startVisitorHubFeed: () => hubs.visitor,
}));

afterEach(() => {
  vi.clearAllMocks();
  useReplayStore.getState().closeAll();
  useServerModeStore.setState({ visitorAccess: "closed" });
  usePersistStore.setState({ phase: { kind: "restoring" } });
});

function visitorReplaying(): void {
  usePersistStore.setState({ phase: { kind: "visitor" } });
  useServerModeStore.setState({ visitorAccess: "realtime" });
  startVisitorRealtime("realtime");
  useReplayStore.getState().open("phone", windowId("cell-1"), "005930");
}

describe("방문자 범위에 따른 실시간 연결", () => {
  test.each(["charts", "closed"] as const)("%s로 낮추면 방문자 허브를 닫고 호가 복기를 끝낸다", (access) => {
    visitorReplaying();

    useServerModeStore.setState({ visitorAccess: access });
    startRealtime("public");

    expect(hubs.visitor.close).toHaveBeenCalled();
    expect(useReplayStore.getState().replays.size).toBe(0);
  });

  test.each(["charts", "closed"] as const)("%s로 낮춰도 살아 있는 구독을 로그인 계정용 허브로 옮기지 않는다", (access) => {
    visitorReplaying();
    const stop = marketSocket.subscribeFeed({ kind: "trades", symbol: "005930", venue: "krx" }, () => {});
    hubs.member.subscribe.mockClear();

    useServerModeStore.setState({ visitorAccess: access });
    startRealtime("public");

    expect(hubs.member.subscribe).not.toHaveBeenCalled();
    stop();
  });

  test("실시간으로 다시 올리면 방문자 허브를 연다", () => {
    visitorReplaying();
    useServerModeStore.setState({ visitorAccess: "charts" });
    startRealtime("public");
    hubs.visitor.open.mockClear();

    useServerModeStore.setState({ visitorAccess: "realtime" });
    startRealtime("public");

    expect(hubs.visitor.open).toHaveBeenCalledTimes(1);
  });
});
