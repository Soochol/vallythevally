import { beforeEach, describe, expect, test } from "vitest";
import { useServerModeStore } from "../api/serverMode";
import { WINDOW_KINDS, type WindowKind } from "../layout/kinds";
import { useCommPanelStore } from "./commPanel";
import { useDrawingSession } from "./drawingSession";
import { useLayoutStore } from "./layout";
import { usePersistStore } from "./persist";
import { passVisitorGate, useLoginPromptStore } from "./visitorGate";

const visitorWindows: readonly WindowKind[] = ["chart", "book", "trades", "program", "ranking"];
const memberWindows = (Object.keys(WINDOW_KINDS) as WindowKind[]).filter((kind) => !visitorWindows.includes(kind));

beforeEach(() => {
  usePersistStore.getState().setPhase({ kind: "visitor" });
  useLoginPromptStore.setState({ open: false });
});

describe("방문자 로그인 문", () => {
  test.each(visitorWindows)("%s 창은 로그인 없이 연다", (kind) => {
    expect(passVisitorGate({ window: kind })).toBe(true);
    expect(useLoginPromptStore.getState().open).toBe(false);
  });

  test.each(memberWindows)("%s 창은 로그인 창을 연다", (kind) => {
    expect(passVisitorGate({ window: kind })).toBe(false);
    expect(useLoginPromptStore.getState().open).toBe(true);
  });

  test.each(["layout", "watchlist", "drawing", "community", "settings"] as const)("%s 기능은 로그인 창을 연다", (feature) => {
    expect(passVisitorGate(feature)).toBe(false);
    expect(useLoginPromptStore.getState().open).toBe(true);
  });

  test.each([["workspace", true], ["home", true], ["calendar", true], ["heatmap", false], ["journal", false]])("%s 페이지 통과는 %s", (page, passes) => {
    expect(passVisitorGate({ page })).toBe(passes);
  });

  test.each([["charts", false], ["realtime", true]] as const)("%s 등급에서 실시간 호가가 필요한 일의 통과는 %s", (visitorAccess, passes) => {
    useServerModeStore.setState({ visitorAccess });
    expect(passVisitorGate("realtime")).toBe(passes);
    expect(useLoginPromptStore.getState().open).toBe(!passes);
  });

  test.each([["charts", false], ["realtime", true]] as const)("%s 등급에서 호가 복기의 통과는 %s", (visitorAccess, passes) => {
    useServerModeStore.setState({ visitorAccess });
    expect(passVisitorGate("replay")).toBe(passes);
    expect(useLoginPromptStore.getState().open).toBe(!passes);
  });

  test("로그인한 사람은 어느 것도 막지 않는다", () => {
    usePersistStore.getState().setPhase({ kind: "ready" });
    expect(passVisitorGate("layout")).toBe(true);
    expect(passVisitorGate({ window: "order" })).toBe(true);
    expect(useLoginPromptStore.getState().open).toBe(false);
  });

  test("막힌 창은 배치에 더하지 않고, 그리기 도구는 잡히지 않고, 채팅은 열리지 않는다", () => {
    const before = useLayoutStore.getState().layout.windows.length;

    expect(useLayoutStore.getState().openWindow("order")).toBeNull();
    useDrawingSession.getState().setTool(useLayoutStore.getState().layout.windows[0]!.id, "trendline");
    useCommPanelStore.getState().toggleChat();

    expect(useLayoutStore.getState().layout.windows).toHaveLength(before);
    expect(useDrawingSession.getState().tool).toBeNull();
    expect(useCommPanelStore.getState().chatOpen).toBe(false);
  });
});
