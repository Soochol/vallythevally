import { describe, expect, test } from "vitest";
import CADDYFILE from "../../../deploy/multiuser/Caddyfile?raw";
import MULTIUSER_INSTALL from "../../../deploy/multiuser-install?raw";
import PUBLIC_POLICY from "../../../crates/server/src/public/csp.txt?raw";
import {
  APP_LOOPBACK_CONNECT_SOURCES,
  appContentSecurityPolicy,
  vaultContentSecurityPolicy,
  vaultWorkerContentSecurityPolicy,
} from "./headers";

function blockOf(label: string): string {
  const start = CADDYFILE.indexOf(`\n${label} {`);
  return CADDYFILE.slice(start, CADDYFILE.indexOf("\n}\n", start));
}

function headerIn(label: string, name: string): string[] {
  return [...blockOf(label).matchAll(new RegExp(`header ${name} "([^"]*)"`, "g"))].map((match) => match[1]!);
}

function directiveMap(policy: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of policy.split(";")) {
    const part = raw.trim();
    if (part === "") continue;
    const space = part.indexOf(" ");
    map.set(part.slice(0, space), part.slice(space + 1));
  }
  return map;
}

describe("운영 원본 헤더", () => {
  test("금고 문서·워커 × 웹·앱 네 변형 CSP가 Caddyfile과 바이트로 일치하고 웹 변형에는 127.0.0.1이 없다", () => {
    const directWeb = vaultContentSecurityPolicy("https://tikk.trading", null, undefined, "web");
    const directApp = vaultContentSecurityPolicy("https://tikk.trading", null, undefined, "app");
    const gatewayWeb = vaultContentSecurityPolicy("https://tikk.trading", "https://gw.tikk.trading", undefined, "web");
    const workerWeb = vaultWorkerContentSecurityPolicy("https://tikk.trading", undefined, "web");
    const workerApp = vaultWorkerContentSecurityPolicy("https://tikk.trading", undefined, "app");

    expect(directWeb).not.toContain("gw.tikk.trading");
    expect(directWeb).not.toContain("127.0.0.1");
    expect(gatewayWeb).toContain("https://gw.tikk.trading");
    expect(gatewayWeb).not.toContain("127.0.0.1");
    expect(workerWeb).not.toContain("127.0.0.1");
    expect(directApp).toContain(APP_LOOPBACK_CONNECT_SOURCES);
    expect(workerApp).toContain(APP_LOOPBACK_CONNECT_SOURCES);

    const webDocMap = directiveMap(directWeb);
    const appDocMap = directiveMap(directApp);
    expect([...appDocMap.keys()]).toEqual([...webDocMap.keys()]);
    for (const [key, value] of webDocMap) {
      if (key === "connect-src") expect(appDocMap.get(key)).toBe(`${value} ${APP_LOOPBACK_CONNECT_SOURCES}`);
      else expect(appDocMap.get(key)).toBe(value);
    }

    const webWorkerMap = directiveMap(workerWeb);
    const appWorkerMap = directiveMap(workerApp);
    expect([...appWorkerMap.keys()]).toEqual([...webWorkerMap.keys()]);
    for (const [key, value] of webWorkerMap) {
      if (key === "connect-src") expect(appWorkerMap.get(key)).toBe(`${value} ${APP_LOOPBACK_CONNECT_SOURCES}`);
      else expect(appWorkerMap.get(key)).toBe(value);
    }

    expect(headerIn("(vault-csp-direct)", "Content-Security-Policy")).toEqual([directWeb]);
    expect(headerIn("(vault-csp-direct-app)", "Content-Security-Policy")).toEqual([directApp]);
    expect(headerIn("(vault-csp-gateway)", "Content-Security-Policy")).toEqual([gatewayWeb]);
    expect(headerIn("(vault-worker-csp-app)", "Content-Security-Policy")).toEqual([workerApp]);

    const vaultBlock = blockOf("(vault-site)");
    const workerPolicies = headerIn("(vault-site)", "Content-Security-Policy");
    expect(workerPolicies).toEqual([workerWeb]);
    expect(directWeb).toContain("style-src 'self';");
    expect(directWeb).not.toContain("'unsafe-inline'");
    expect(directWeb).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(directWeb).toContain("worker-src 'self';");
    expect(directWeb).toContain("https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org;");
    expect(workerWeb).toContain("connect-src https://tikk.trading https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org");
    expect(workerWeb).not.toContain("'unsafe-eval'");
    expect(vaultBlock).toContain("import /opt/tikk/web/vault-csp.caddy");
    expect(vaultBlock).toContain("handle_path /app/*");
    expect(vaultBlock).toContain('header Cache-Control "private"');
    expect(vaultBlock).toContain('header Vary "User-Agent"');
    expect(vaultBlock.indexOf('header Cache-Control "private"')).toBeLessThan(vaultBlock.indexOf("handle @desktop_app"));
    expect(vaultBlock.indexOf('header Vary "User-Agent"')).toBeLessThan(vaultBlock.indexOf("handle @desktop_app"));
    expect(vaultBlock).toContain("import vault-csp-direct-app");
    expect(vaultBlock).toContain("import vault-worker-csp-app");
    expect(headerIn("(vault-site)", "Origin-Agent-Cluster")).toEqual(["?1", "?1"]);
    expect(MULTIUSER_INSTALL).toContain("import vault-csp-direct");
    expect(MULTIUSER_INSTALL).not.toContain("import vault-csp-gateway");
    expect(MULTIUSER_INSTALL).toContain("vault-app-direct");
    expect(vaultBlock).not.toContain("vault-app-direct");
  });

  test("앱 화면 CSP는 공개 서버 정책(WASM 허용)에 실시간·금고 출처만 더하고 Trusted Types를 요구하지 않는다", () => {
    const policy = appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://vault.tikk.trading");
    const directives = policy.split(";").map((part) => part.trim());
    expect(directives).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(directives).toContain("style-src 'self' 'unsafe-inline'");
    expect(directives).toContain("connect-src 'self' wss://rt.tikk.trading");
    expect(directives).toContain("worker-src 'self'");
    expect(policy).not.toContain("require-trusted-types-for");
  });

  test("앱 화면 CSP는 ADR 0060의 출처만 열고 금고 문서와 내부 경로는 앱 출처에서 내주지 않는다", () => {
    expect(headerIn("(app-site)", "Content-Security-Policy")).toEqual([appContentSecurityPolicy(PUBLIC_POLICY, "wss://rt.tikk.trading", "https://vault.tikk.trading")]);
    const app = blockOf("(app-site)");
    expect(app).toMatch(/handle \/internal\/\* \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault\.html \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault-csp\.caddy \{\n\t\trespond 404/);
    expect(app).toMatch(/handle \/vault-app-direct \{\n\t\trespond 404/);
  });

  test("직접 입구와 터널 입구는 호스트마다 같은 처리 snippet을 쓰고 압축은 직접 입구만 한다", () => {
    const tunnel = "{$TIKK_ENTRY_TUNNEL_PORT:8081}";
    const sites = [
      ["tikk.trading", `http://tikk.trading:${tunnel}, http://127.0.0.1:${tunnel}`, "app-site"],
      ["vault.tikk.trading", `http://vault.tikk.trading:${tunnel}`, "vault-site"],
      ["rt.tikk.trading", `http://rt.tikk.trading:${tunnel}`, "rt-site"],
    ] as const;
    for (const [direct, loopback, snippet] of sites) {
      expect(blockOf(direct)).toBe(`\n${direct} {\n\timport direct\n\timport ${snippet}`);
      expect(blockOf(loopback)).toBe(`\n${loopback} {\n\timport tunnel\n\timport ${snippet}`);
    }
    expect(blockOf("(tunnel)")).toContain("bind 127.0.0.1 [::1]");
    expect(blockOf("(tunnel)")).not.toContain("encode");
    expect(blockOf("(direct)")).toContain("encode zstd gzip");
  });

  test("퇴역한 게이트웨이 호스트는 입구에 사이트도 상류도 없다", () => {
    expect(CADDYFILE).not.toMatch(/^(http:\/\/)?gw\./m);
    expect(CADDYFILE).not.toContain("gw-site");
    expect(CADDYFILE).not.toContain("TIKK_GW_UPSTREAM");
  });

  test("모든 상류 넘김은 클라이언트 IP 헤더 둘을 덮어쓴다", () => {
    const proxies = CADDYFILE.match(/reverse_proxy [^\n]*(\n\t\t\timport client-ip\n)?/g)!;
    expect(proxies).toHaveLength(3);
    for (const proxy of proxies) expect(proxy).toContain("import client-ip");
    expect(blockOf("(client-ip)")).toContain("header_up X-Tikk-Client-Ip {client_ip}");
    expect(blockOf("(client-ip)")).toContain("header_up CF-Connecting-IP {client_ip}");
  });
});
