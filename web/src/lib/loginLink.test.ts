import { describe, expect, test } from "vitest";
import { heldLoginToken, holdLoginToken, releaseLoginToken, safeReturnTo } from "./loginLink";

function entry(state: unknown) {
  const addresses: string[] = [];
  return {
    addresses,
    state,
    replaceState(next: unknown, _unused: string, url?: string | URL | null) {
      this.state = next;
      if (url !== undefined && url !== null) addresses.push(String(url));
    },
  };
}

describe("holdLoginToken", () => {
  test("/login의 #token은 주소에서 지우고 그 기록 항목에만 남긴다", () => {
    const history = entry({ idx: 0 });
    holdLoginToken(new URL("https://tikk.test/chart#token=ignored"), history);
    expect(history.addresses).toEqual([]);
    expect(heldLoginToken(history)).toBeNull();

    holdLoginToken(new URL("https://tikk.test/login?login=error#token=abc123"), history);
    expect(history.addresses).toEqual(["/login?login=error"]);
    expect(history.state).toMatchObject({ idx: 0 });
    expect(heldLoginToken(history)).toBe("abc123");
    expect(heldLoginToken(entry(null))).toBeNull();

    releaseLoginToken(history);
    expect(history.state).toEqual({ idx: 0 });
    expect(heldLoginToken(history)).toBeNull();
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
