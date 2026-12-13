import { describe, expect, test } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import { syncView } from "./syncView";

const signedIn: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "0123456789abcdef0123",
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: 100, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};

describe("동기화 표시 문장", () => {
  test("로컬 전용과 상태를 모를 때는 표시가 없고, 로그인 안 함은 로그인 필요다", () => {
    expect(syncView(null)).toBeNull();
    expect(syncView({ state: "local_only" })).toBeNull();
    expect(syncView({ state: "signed_out" })).toEqual({ label: "로그인 필요", tone: "red" });
    expect(syncView(signedIn)).toEqual({ label: "동기화됨", tone: "mint" });
  });
});
