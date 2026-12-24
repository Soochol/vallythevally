// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LoginProgress } from "../api/generated/contract/LoginProgress";
import { applyLoginProgress, recallPendingMail, rememberPendingMail } from "./emailLogin";

afterEach(() => sessionStorage.clear());

describe("applyLoginProgress", () => {
  test.each<[LoginProgress, string]>([
    [{ state: "signed_in", returnTo: "/chart?symbol=005930" }, "/chart?symbol=005930"],
    [{ state: "signed_in", returnTo: "//evil.test" }, "/"],
    [{ state: "app_handoff", location: "http://127.0.0.1:53111/callback?code=x" }, "http://127.0.0.1:53111/callback?code=x"],
    [{ state: "choose_link" }, "/login"],
  ])("%j는 %s로 이동하고 화면에 남길 것이 없다", (progress, destination) => {
    const go = vi.fn();
    expect(applyLoginProgress(progress, go)).toBeNull();
    expect(go).toHaveBeenCalledExactlyOnceWith(destination);
  });

  test("화면에 머무는 상태는 이동하지 않고 돌려준다", () => {
    const go = vi.fn();
    expect(applyLoginProgress({ state: "wrong_code", attemptsLeft: 3 }, go)).toEqual({ state: "wrong_code", attemptsLeft: 3 });
    expect(go).not.toHaveBeenCalled();
  });
});

describe("메일을 기다리는 상태", () => {
  test("이메일과 만료 시각만 남기고, 만료된 것은 되살리지 않는다", () => {
    rememberPendingMail({ email: "me@example.test", expiresAtMs: 5_000 });

    expect(Object.values(sessionStorage).map((value) => JSON.parse(value as string))).toEqual([{ email: "me@example.test", expiresAtMs: 5_000 }]);
    expect(recallPendingMail(4_999)).toEqual({ email: "me@example.test", expiresAtMs: 5_000 });
    expect(recallPendingMail(5_000)).toBeNull();
  });
});
