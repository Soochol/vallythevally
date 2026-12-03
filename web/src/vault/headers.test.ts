import { describe, expect, test } from "vitest";
import CADDYFILE from "../../../deploy/multiuser/Caddyfile?raw";
import PUBLIC_POLICY from "../../../crates/server/src/public/csp.txt?raw";
import { appContentSecurityPolicy, vaultContentSecurityPolicy } from "./headers";

function headerIn(site: string, name: string): string[] {
  const start = CADDYFILE.indexOf(`\n${site} {`);
  const block = CADDYFILE.slice(start, CADDYFILE.indexOf("\n}\n", start));
  return [...block.matchAll(new RegExp(`header ${name} "([^"]*)"`, "g"))].map((match) => match[1]!);
}

describe("운영 원본 헤더", () => {
  test("금고는 e2e가 걸고 도는 CSP와 같은 값을 금고 문서에만 건다", () => {
    expect(headerIn("vault.tikk.trading", "Content-Security-Policy")).toEqual([vaultContentSecurityPolicy("https://tikk.trading", "https://gw.tikk.trading")]);
    expect(headerIn("vault.tikk.trading", "Origin-Agent-Cluster")).toEqual(["?1"]);
  });

  test("앱 화면 CSP는 공개 서버 정책(WASM 허용)에 실시간·게이트웨이·금고 출처만 더하고 Trusted Types를 요구하지 않는다", () => {
    const policy = appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://gw.tikk.trading", "https://vault.tikk.trading");
    expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(policy).toContain("connect-src 'self' wss://rt.tikk.trading https://gw.tikk.trading wss://gw.tikk.trading");
    expect(policy).toContain("worker-src 'self'");
    expect(policy).not.toContain("require-trusted-types-for");
  });

  test("앱 화면 CSP는 ADR 0060의 출처만 열고 금고 문서와 내부 경로는 앱 출처에서 내주지 않는다", () => {
    expect(headerIn("tikk.trading", "Content-Security-Policy")).toEqual([appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://gw.tikk.trading", "https://vault.tikk.trading")]);
    const app = CADDYFILE.slice(CADDYFILE.indexOf("\ntikk.trading {"));
    expect(app).toMatch(/handle \/internal\/\* \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault\.html \{\n\t\trespond 404/);
  });
});
