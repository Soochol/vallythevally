import { describe, expect, test } from "vitest";
import CADDYFILE from "../../../deploy/multiuser/Caddyfile?raw";
import MULTIUSER_INSTALL from "../../../deploy/multiuser-install?raw";
import PUBLIC_POLICY from "../../../crates/server/src/public/csp.txt?raw";
import { appContentSecurityPolicy, vaultContentSecurityPolicy, vaultWorkerContentSecurityPolicy } from "./headers";

function blockOf(label: string): string {
  const start = CADDYFILE.indexOf(`\n${label} {`);
  return CADDYFILE.slice(start, CADDYFILE.indexOf("\n}\n", start));
}

function headerIn(label: string, name: string): string[] {
  return [...blockOf(label).matchAll(new RegExp(`header ${name} "([^"]*)"`, "g"))].map((match) => match[1]!);
}

describe("운영 원본 헤더", () => {
  test("직결 금고 CSP에는 게이트웨이 출처가 없고, 옛 모드 금고 CSP에는 게이트웨이 출처가 있다", () => {
    const directPolicy = vaultContentSecurityPolicy("https://tikk.trading", null);
    const gatewayPolicy = vaultContentSecurityPolicy("https://tikk.trading", "https://gw.tikk.trading");
    expect(directPolicy).not.toContain("gw.tikk.trading");
    expect(gatewayPolicy).toContain("https://gw.tikk.trading");

    expect(headerIn("(vault-csp-direct)", "Content-Security-Policy")).toEqual([directPolicy]);
    expect(headerIn("(vault-csp-gateway)", "Content-Security-Policy")).toEqual([gatewayPolicy]);

    const workerPolicies = headerIn("(vault-site)", "Content-Security-Policy");
    expect(workerPolicies).toEqual([vaultWorkerContentSecurityPolicy("https://tikk.trading")]);
    const workerPolicy = workerPolicies[0]!;
    expect(directPolicy).toContain("style-src 'self';");
    expect(directPolicy).not.toContain("'unsafe-inline'");
    expect(directPolicy).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(directPolicy).toContain("worker-src 'self';");
    expect(directPolicy).toContain("https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org;");
    expect(workerPolicy).toContain("connect-src https://tikk.trading https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org");
    expect(workerPolicy).not.toContain("'unsafe-eval'");
    expect(blockOf("(vault-site)")).toContain("import /opt/tikk/web/vault-csp.caddy");
    expect(headerIn("(vault-site)", "Origin-Agent-Cluster")).toEqual(["?1"]);
    expect(MULTIUSER_INSTALL).toContain("import vault-csp-direct");
    expect(MULTIUSER_INSTALL).toContain("import vault-csp-gateway");
  });

  test("앱 화면 CSP는 공개 서버 정책(WASM 허용)에 실시간·게이트웨이·금고 출처만 더하고 Trusted Types를 요구하지 않는다", () => {
    const policy = appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://gw.tikk.trading", "https://vault.tikk.trading");
    const directives = policy.split(";").map((part) => part.trim());
    expect(directives).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(directives).toContain("style-src 'self' 'unsafe-inline'");
    expect(directives).toContain("connect-src 'self' wss://rt.tikk.trading https://gw.tikk.trading wss://gw.tikk.trading");
    expect(directives).toContain("worker-src 'self'");
    expect(policy).not.toContain("require-trusted-types-for");
  });

  test("앱 화면 CSP는 ADR 0060의 출처만 열고 금고 문서와 내부 경로는 앱 출처에서 내주지 않는다", () => {
    expect(headerIn("(app-site)", "Content-Security-Policy")).toEqual([appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://gw.tikk.trading", "https://vault.tikk.trading")]);
    const app = blockOf("(app-site)");
    expect(app).toMatch(/handle \/internal\/\* \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault\.html \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault-csp\.caddy \{\n\t\trespond 404/);
  });

  test("직접 입구와 터널 입구는 호스트마다 같은 처리 snippet을 쓰고 압축은 직접 입구만 한다", () => {
    const tunnel = "{$TIKK_ENTRY_TUNNEL_PORT:8081}";
    const sites = [
      ["tikk.trading", `http://tikk.trading:${tunnel}, http://127.0.0.1:${tunnel}`, "app-site"],
      ["vault.tikk.trading", `http://vault.tikk.trading:${tunnel}`, "vault-site"],
      ["rt.tikk.trading", `http://rt.tikk.trading:${tunnel}`, "rt-site"],
      ["gw.tikk.trading", `http://gw.tikk.trading:${tunnel}`, "gw-site"],
    ] as const;
    for (const [direct, loopback, snippet] of sites) {
      expect(blockOf(direct)).toBe(`\n${direct} {\n\timport direct\n\timport ${snippet}`);
      expect(blockOf(loopback)).toBe(`\n${loopback} {\n\timport tunnel\n\timport ${snippet}`);
    }
    expect(blockOf("(tunnel)")).toContain("bind 127.0.0.1 [::1]");
    expect(blockOf("(tunnel)")).not.toContain("encode");
    expect(blockOf("(direct)")).toContain("encode zstd gzip");
  });

  test("모든 상류 넘김은 클라이언트 IP 헤더 둘을 덮어쓴다", () => {
    const proxies = CADDYFILE.match(/reverse_proxy [^\n]*(\n\t\t\timport client-ip\n)?/g)!;
    expect(proxies).toHaveLength(4);
    for (const proxy of proxies) expect(proxy).toContain("import client-ip");
    expect(blockOf("(client-ip)")).toContain("header_up X-Tikk-Client-Ip {client_ip}");
    expect(blockOf("(client-ip)")).toContain("header_up CF-Connecting-IP {client_ip}");
  });
});
