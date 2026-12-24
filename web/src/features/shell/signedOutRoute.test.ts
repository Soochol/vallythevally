import { describe, expect, test } from "vitest";
import { resolveSignedOutView } from "./signedOutRoute";

const closed = { signedOutRedirect: false, desktop: true, visitorAccess: "closed" } as const;

const OTHER_PAGES = ["/home", "/market", "/heatmap", "/etf", "/journal", "/journal/analytics", "/backtest", "/board", "/board/p-1", "/ops", "/unknown"];

describe("resolveSignedOutView", () => {
  test("/는 로그아웃 홈을 보여준다", () => {
    expect(resolveSignedOutView({ ...closed, pathname: "/" })).toEqual({ kind: "home" });
  });

  test.each(["/chart", ...OTHER_PAGES])("등급이 닫혔으면 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, pathname })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(["charts", "realtime"] as const)("등급이 %s인 데스크톱의 /chart는 작업 화면이다", (visitorAccess) => {
    expect(resolveSignedOutView({ ...closed, visitorAccess, pathname: "/chart" })).toEqual({ kind: "workspace" });
  });

  test("휴대폰 폭에서는 등급이 열려 있어도 /chart를 /로 보낸다", () => {
    expect(resolveSignedOutView({ ...closed, desktop: false, visitorAccess: "realtime", pathname: "/chart" })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(OTHER_PAGES)("등급이 열려 있어도 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, visitorAccess: "realtime", pathname })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(["/collector", "/home", "/chart"])("signedOutRedirect 경로 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, visitorAccess: "realtime", signedOutRedirect: true, pathname })).toEqual({ kind: "redirect", to: "/" });
  });
});
