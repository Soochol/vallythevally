import { describe, expect, test } from "vitest";
import { resolveSignedOutView } from "./signedOutRoute";

describe("resolveSignedOutView", () => {
  test("/는 로그아웃 홈을 보여준다", () => {
    expect(resolveSignedOutView({ pathname: "/", signedOutRedirect: false })).toEqual({ kind: "home" });
  });

  test.each([
    "/chart",
    "/home",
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
  ])("%s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ pathname, signedOutRedirect: false })).toEqual({ kind: "redirect", to: "/" });
  });

  test.each(["/collector", "/home"])("signedOutRedirect 경로 %s는 /로 보낸다", (pathname) => {
    expect(resolveSignedOutView({ pathname, signedOutRedirect: true })).toEqual({ kind: "redirect", to: "/" });
  });
});
