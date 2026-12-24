import { describe, expect, test, vi } from "vitest";
import { heldLoginToken, holdLoginToken, safeReturnTo } from "./loginLink";

describe("holdLoginToken", () => {
  test("/login의 #token은 곧바로 주소에서 지우고 값만 남긴다", () => {
    const replaceAddress = vi.fn();
    holdLoginToken(new URL("https://tikk.test/chart#token=ignored"), replaceAddress);
    expect(replaceAddress).not.toHaveBeenCalled();
    expect(heldLoginToken()).toBeNull();

    holdLoginToken(new URL("https://tikk.test/login?login=error#token=abc123"), replaceAddress);
    expect(replaceAddress).toHaveBeenCalledWith("/login?login=error");
    expect(heldLoginToken()).toBe("abc123");
  });
});

describe("safeReturnTo", () => {
  test.each(["/", "/chart?symbol=005930", "/board/p-1"])("같은 곳 경로 %s는 그대로 쓴다", (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  test.each(["//evil.test", "/\\evil.test", "https://evil.test/", "chart", "", "/login", "/login?app=x", "/a\nb"])("%j는 /로 바꾼다", (path) => {
    expect(safeReturnTo(path)).toBe("/");
  });
});
