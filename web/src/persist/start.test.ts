import { describe, expect, test, vi } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { start, type StartDeps } from "./start";
import { stepFor } from "./startFlow";

const signedIn: AccountStatus = { state: "signed_in", provider: "naver", accountId: "abcdef0123456789", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };

function harness(first: AccountStatus | "unreadable") {
  let listener: (s: AccountStatus) => void = () => {};
  const deps = {
    loadAccount: vi.fn(async () => {
      if (first === "unreadable") throw new Error("offline");
      listener(first);
    }),
    knownStatus: vi.fn((): AccountStatus | null => null),
    boot: vi.fn(async () => {}),
    suspendSetup: vi.fn(),
    reload: vi.fn(),
    visiting: vi.fn(() => false),
    subscribe: (l: (s: AccountStatus) => void) => ((listener = l), () => {}),
  } satisfies StartDeps;
  return { deps, push: (s: AccountStatus) => listener(s) };
}

describe("시작 흐름의 상태별 분기", () => {
  test.each([["local_only", { state: "local_only" } as AccountStatus], ["signed_in", signedIn]])("%s이면 셋업을 되살린다", async (_name, status) => {
    const { deps } = harness(status);
    await start(deps);
    expect(deps.boot).toHaveBeenCalledOnce();
  });

  test("signed_out이면 셋업을 되살리지 않는다", async () => {
    const { deps } = harness({ state: "signed_out" });
    await start(deps);
    expect(deps.boot).not.toHaveBeenCalled();
  });

  test("계정 상태를 읽지 못하면 지금의 시작 길로 간다", async () => {
    const { deps } = harness("unreadable");
    await start(deps);
    expect(deps.boot).toHaveBeenCalledOnce();
  });

  test("밀어 준 상태로 이미 로그인 화면이면 GET이 실패해도 셋업을 읽지 않는다", async () => {
    const { deps } = harness("unreadable");
    deps.knownStatus.mockReturnValue({ state: "signed_out" });
    await start(deps);
    expect(deps.boot).not.toHaveBeenCalled();
  });

  test("실행 중에 signed_out이 되면 저장을 멈추고 다시 로그인하면 새로 시작한다", async () => {
    const { deps, push } = harness(signedIn);
    await start(deps);
    push({ state: "signed_out" });
    expect(deps.suspendSetup).toHaveBeenCalledOnce();
    expect(deps.reload).not.toHaveBeenCalled();
    push(signedIn);
    expect(deps.reload).toHaveBeenCalledOnce();
  });

  test("방문자 화면에서 로그인 상태가 오면 되살리지 않고 새로 연다", async () => {
    const { deps, push } = harness({ state: "signed_out" });
    await start(deps);
    deps.visiting.mockReturnValue(true);
    push(signedIn);
    expect(deps.reload).toHaveBeenCalledOnce();
    expect(deps.boot).not.toHaveBeenCalled();
  });

  test("로그인 화면에서 열린 상태가 오면 처음 한 번만 되살린다", async () => {
    const { deps, push } = harness({ state: "signed_out" });
    await start(deps);
    push(signedIn);
    push(signedIn);
    expect(deps.boot).toHaveBeenCalledOnce();
    expect(deps.reload).not.toHaveBeenCalled();
  });
});

test("계정이 바뀌어도 실행 중이면 아무것도 하지 않는다", () => {
  expect(stepFor("running", signedIn)).toBe("none");
  expect(stepFor("suspended", { state: "signed_out" })).toBe("none");
});
