import { describe, expect, it } from "vitest";
import vaultCss from "../vault/vault.css?raw";
import tokensCss from "../styles/tokens.css?raw";

const DIRECT_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;

describe("금고 화면 모양", () => {
  it("별도 출처 화면도 앱과 같은 토큰 파일을 빌드에 담는다", () => {
    expect(vaultCss).toContain('@import "../styles/tokens.css";');
  });

  it("색을 직접 쓰지 않는다", () => {
    expect(vaultCss.match(DIRECT_COLOR)).toBeNull();
  });

  it("쓰는 변수는 모두 토큰 파일에 있다", () => {
    const used = [...vaultCss.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!);
    expect(used.filter((name) => !tokensCss.includes(`${name}:`))).toEqual([]);
  });
});
