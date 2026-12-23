import { expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { returnsHome } from "./loginReturn";

const sync = { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null };
const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "0123456789abcdef0123", signedInAt: 1, sync };
const desktopReturn = { marked: true, publicMode: true, desktop: true };

test("공개 데스크톱에서 로그인하고 돌아왔을 때만 홈으로 보낸다", () => {
  expect(returnsHome(signedIn, desktopReturn)).toBe(true);
  expect(returnsHome(signedIn, { ...desktopReturn, marked: false })).toBe(false);
  expect(returnsHome(signedIn, { ...desktopReturn, desktop: false })).toBe(false);
  expect(returnsHome(signedIn, { ...desktopReturn, publicMode: false })).toBe(false);
  expect(returnsHome({ state: "signed_out" }, desktopReturn)).toBe(false);
  expect(returnsHome({ state: "local_only" }, desktopReturn)).toBe(false);
});
