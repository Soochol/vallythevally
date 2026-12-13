import { beforeEach, describe, expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { useAccountStore } from "./account";

const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "0123456789abcdef", signedInAt: 1_700_000_000, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };

beforeEach(() => useAccountStore.setState({ status: null, pushes: 0, loginFailure: null }));

describe("계정 상태 저장소", () => {
  test("요청하는 사이 변경이 왔으면 GET 응답은 버린다", () => {
    const { receivePush, receiveSnapshot } = useAccountStore.getState();
    const before = useAccountStore.getState().pushes;
    receivePush({ state: "signed_out" });
    receiveSnapshot(signedIn, before);
    expect(useAccountStore.getState().status).toEqual({ state: "signed_out" });
  });

  test("메시지가 없었으면 GET 응답을 받는다", () => {
    const { receiveSnapshot } = useAccountStore.getState();
    receiveSnapshot(signedIn, useAccountStore.getState().pushes);
    expect(useAccountStore.getState().status).toEqual(signedIn);
  });
});
