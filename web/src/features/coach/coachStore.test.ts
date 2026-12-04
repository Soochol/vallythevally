import { beforeEach, expect, test } from "vitest";
import { useCoachStore } from "./coachStore";

beforeEach(() => useCoachStore.getState().reset());

test("requestReplay는 pending-replay 상태가 되고 자동 시작을 막는다", () => {
  const store = useCoachStore.getState();
  store.requestReplay();
  expect(useCoachStore.getState().state.kind).toBe("pending-replay");

  store.startAuto();
  expect(useCoachStore.getState().state.kind).toBe("pending-replay");
});

test("pending-replay에서 startReplay는 복기 투어를 시작하고 cancelPendingReplay는 idle로 돌린다", () => {
  const store = useCoachStore.getState();
  store.requestReplay();
  store.cancelPendingReplay();
  expect(useCoachStore.getState().state.kind).toBe("idle");

  store.requestReplay();
  store.startReplay();
  expect(useCoachStore.getState().state).toMatchObject({ kind: "active", origin: "replay", index: 0 });

  store.cancelPendingReplay();
  expect(useCoachStore.getState().state.kind).toBe("active");
});
