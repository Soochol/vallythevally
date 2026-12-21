import { describe, expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { loginReturn, openKeyWizard, useWizardStore, wizardVisible } from "./setupWizardOpen";

const sync = { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null };
const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "0123456789abcdef0123", signedInAt: 1, sync };

describe("마법사를 여는 때", () => {
  test("로컬 로그인 복귀는 마법사를 열고, 공개 데스크톱 복귀는 홈으로 보내며, 모바일 복귀는 이동하지 않는다", () => {
    expect(loginReturn(signedIn, true)).toBe("open");
    expect(loginReturn(signedIn, true, true, true)).toBe("home");
    expect(loginReturn(signedIn, true, true, false)).toBe("none");
    expect(loginReturn(signedIn, false, true, true)).toBe("none");
    expect(loginReturn(signedIn, false)).toBe("none");
    expect(loginReturn({ state: "signed_out" }, true)).toBe("none");
    expect(loginReturn({ state: "signed_out" }, true, true, true)).toBe("none");
    expect(loginReturn({ state: "local_only" }, true)).toBe("none");
  });

  test("로그인 안 함에서는 보이지 않고 로컬 전용과 로그인에서는 열었을 때만 보인다", () => {
    expect(wizardVisible({ state: "local_only" }, false)).toBe(false);
    expect(wizardVisible({ state: "local_only" }, true)).toBe(true);
    expect(wizardVisible({ state: "signed_out" }, true)).toBe(false);
    expect(wizardVisible(signedIn, false)).toBe(false);
    expect(wizardVisible(signedIn, true)).toBe(true);
  });

  test("openKeyWizard는 마법사를 열고 hide는 닫는다", () => {
    useWizardStore.getState().hide();
    openKeyWizard();
    expect(useWizardStore.getState().open).toBe(true);
    useWizardStore.getState().hide();
    expect(useWizardStore.getState().open).toBe(false);
  });
});
