import { expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import { aimLoginAt, loginReturnPath, loginReturnTarget } from "./loginReturn";

const sync = { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null };
const signedIn: AccountStatus = { state: "signed_in", provider: "google", accountId: "0123456789abcdef0123", signedInAt: 1, sync };
const desktopReturn = { marker: "/", publicMode: true, desktop: true };

test("공개 데스크톱에서 로그인하고 돌아왔을 때만 적어 둔 곳으로 보낸다", () => {
  expect(loginReturnPath(signedIn, desktopReturn)).toBe("/");
  expect(loginReturnPath(signedIn, { ...desktopReturn, marker: "/chart?symbol=000660" })).toBe("/chart?symbol=000660");
  expect(loginReturnPath(signedIn, { ...desktopReturn, marker: null })).toBeNull();
  expect(loginReturnPath(signedIn, { ...desktopReturn, desktop: false })).toBeNull();
  expect(loginReturnPath(signedIn, { ...desktopReturn, publicMode: false })).toBeNull();
  expect(loginReturnPath({ state: "signed_out" }, desktopReturn)).toBeNull();
  expect(loginReturnPath({ state: "local_only" }, desktopReturn)).toBeNull();
});

test.each(["1", "https://other.example/", "//other.example/", "/login"])("앱 밖을 가리키는 표시 %s는 홈으로 보낸다", (marker) => {
  expect(loginReturnPath(signedIn, { ...desktopReturn, marker })).toBe("/");
});

test("메뉴에서 고른 페이지가 있으면 로그인한 뒤 그곳으로 간다", () => {
  aimLoginAt("/heatmap");
  expect(loginReturnTarget()).toBe("/heatmap");
  aimLoginAt(null);
});
