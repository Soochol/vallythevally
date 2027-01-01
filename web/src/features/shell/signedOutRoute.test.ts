import { describe, expect, test } from "vitest";
import { resolveSignedOutView } from "./signedOutRoute";

const closed = { signedOutRedirect: false, desktop: true, visitorAccess: "closed" } as const;

const OTHER_PAGES = ["/home", "/market", "/heatmap", "/etf", "/journal", "/journal/analytics", "/backtest", "/board", "/board/p-1", "/ops", "/unknown"];

describe("resolveSignedOutView", () => {
  test("/는 로그아웃 홈을 보여준다", () => {
    expect(resolveSignedOutView({ ...closed, pathname: "/" })).toEqual({ kind: "page", page: "home" });
  });

  test.each([true, false])("/calendar는 등급과 화면 폭에 상관없이 로그인 없이 연다 (데스크톱 %s)", (desktop) => {
    expect(resolveSignedOutView({ ...closed, desktop, pathname: "/calendar" })).toEqual({ kind: "page", page: "calendar" });
  });

  test.each(["/chart", "/stock/005930", ...OTHER_PAGES])("등급이 닫혔으면 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, pathname })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(["charts", "realtime"] as const)("등급이 %s인 데스크톱의 /chart와 종목 분석은 작업 화면 틀로 연다", (visitorAccess) => {
    for (const pathname of ["/chart", "/stock/005930"]) expect(resolveSignedOutView({ ...closed, visitorAccess, pathname })).toEqual({ kind: "workspace" });
  });

  test.each(["/chart", "/stock/005930"])("휴대폰 폭에서는 등급이 열려 있어도 %s를 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, desktop: false, visitorAccess: "realtime", pathname })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(OTHER_PAGES)("등급이 열려 있어도 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, visitorAccess: "realtime", pathname })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(["/collector", "/home", "/chart"])("signedOutRedirect 경로 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ ...closed, visitorAccess: "realtime", signedOutRedirect: true, pathname })).toEqual({ kind: "redirect", to: "/" });
  });
});
