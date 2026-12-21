import { describe, expect, test } from "vitest";
import { resolveSignedOutView } from "./signedOutRoute";

describe("resolveSignedOutView", () => {
  test.each(["/home", "/home/"])("데스크톱 %s는 로그아웃 홈을 보여준다", (pathname) => {
    expect(resolveSignedOutView({ desktop: true, pathname, signedOutRedirect: false })).toEqual({
      kind: "home",
    });
  });

  test.each([
    "/",
    "/market",
    "/heatmap",
    "/etf",
    "/journal",
    "/journal/analytics",
    "/backtest",
    "/board",
    "/board/p-1",
    "/ops",
    "/unknown",
  ])("데스크톱 %s는 /home으로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ desktop: true, pathname, signedOutRedirect: false })).toEqual({
      kind: "redirect",
      to: "/home",
    });
  });

  test.each(["/collector", "/home"])("데스크톱 signedOutRedirect 경로 %s는 /home으로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ desktop: true, pathname, signedOutRedirect: true })).toEqual({
      kind: "redirect",
      to: "/home",
    });
  });

  test.each(["/", "/home", "/market", "/etf", "/board/p-1"])("모바일 %s는 랜딩을 보여준다", (pathname) => {
    expect(resolveSignedOutView({ desktop: false, pathname, signedOutRedirect: false })).toEqual({
      kind: "landing",
    });
  });

  test.each(["/collector", "/home", "/"])("모바일 signedOutRedirect 경로 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ desktop: false, pathname, signedOutRedirect: true })).toEqual({
      kind: "redirect",
      to: "/",
    });
  });
});
