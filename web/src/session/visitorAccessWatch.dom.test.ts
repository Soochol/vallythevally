// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useServerModeStore } from "../api/serverMode";
import { useAccountStore } from "../stores/account";
import { usePersistStore } from "../stores/persist";
import { startVisitorAccessWatch, VISITOR_ACCESS_WATCH_MS } from "./visitorAccessWatch";

let stop: () => void = () => {};

function watch(reply: () => Promise<unknown>) {
  const read = vi.fn(reply);
  const onChange = vi.fn();
  stop = startVisitorAccessWatch(onChange, read);
  return { read, onChange };
}

const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const access = () => useServerModeStore.getState().visitorAccess;
const showPage = (state: "visible" | "hidden") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  useServerModeStore.setState({ kind: "public", marketClosedToday: false, visitorAccess: "realtime" });
  usePersistStore.setState({ phase: { kind: "visitor" } });
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useServerModeStore.setState({ kind: "local", marketClosedToday: null, visitorAccess: "closed" });
  usePersistStore.setState({ phase: { kind: "restoring" } });
  useAccountStore.setState({ status: null });
});

describe("방문자 공개 범위 지켜보기", () => {
  test("30초마다 묻고 바뀐 범위만 알리며 다른 서버 상태는 그대로 둔다", async () => {
    let reply = "realtime";
    const { read, onChange } = watch(async () => ({ mode: "public", marketClosedToday: true, visitorAccess: reply }));

    await elapse(VISITOR_ACCESS_WATCH_MS - 1);
    expect(read).not.toHaveBeenCalled();
    await elapse(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();

    reply = "charts";
    await elapse(VISITOR_ACCESS_WATCH_MS);
    expect(access()).toBe("charts");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(useServerModeStore.getState().marketClosedToday).toBe(false);
  });

  test.each([
    ["요청 실패", async () => Promise.reject(new Error("offline"))],
    ["알 수 없는 응답", async () => ({ nope: true })],
  ])("%s이면 지금 상태를 지킨다", async (_name, reply) => {
    const { read, onChange } = watch(reply);

    await elapse(VISITOR_ACCESS_WATCH_MS * 2);

    expect(read).toHaveBeenCalledTimes(2);
    expect(useServerModeStore.getState()).toMatchObject({ kind: "public", marketClosedToday: false, visitorAccess: "realtime" });
    expect(onChange).not.toHaveBeenCalled();
  });

  test("작업 화면을 연 적 없는 로그아웃 화면도 묻고 범위를 따른다", async () => {
    const { read } = watch(async () => ({ mode: "public", visitorAccess: "closed" }));
    usePersistStore.setState({ phase: { kind: "restoring" } });
    useAccountStore.setState({ status: { state: "signed_out" } });

    await elapse(VISITOR_ACCESS_WATCH_MS);

    expect(read).toHaveBeenCalledTimes(1);
    expect(access()).toBe("closed");
  });

  test("방문자가 아니면 묻지 않고 범위가 바뀌어도 알리지 않는다", async () => {
    const { read, onChange } = watch(async () => ({ mode: "public", visitorAccess: "charts" }));
    usePersistStore.setState({ phase: { kind: "ready" } });

    await elapse(VISITOR_ACCESS_WATCH_MS * 2);
    showPage("visible");
    useServerModeStore.setState({ visitorAccess: "closed" });

    expect(read).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  test("가려진 화면이 다시 보이면 곧바로 묻는다", async () => {
    const { read } = watch(async () => ({ mode: "public", visitorAccess: "closed" }));

    showPage("hidden");
    await elapse(0);
    expect(read).not.toHaveBeenCalled();
    showPage("visible");
    await elapse(0);

    expect(read).toHaveBeenCalledTimes(1);
    expect(access()).toBe("closed");
  });

  test("자정 갱신처럼 다른 곳에서 바꾼 범위도 방문자에게 알린다", () => {
    const { onChange } = watch(async () => null);

    useServerModeStore.setState({ visitorAccess: "charts" });

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
