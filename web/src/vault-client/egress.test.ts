import { describe, expect, test } from "vitest";
import { fetchGatewayEgress, gatewayHttpOrigin, parseGatewayEgress } from "./egress";

describe("게이트웨이 출구 IP 조회", () => {
  test("소켓 주소에서 게이트웨이 HTTP 출처를 계산한다", () => {
    expect(gatewayHttpOrigin("wss://gw.tikk.trading/v1/gateway")).toBe("https://gw.tikk.trading");
    expect(gatewayHttpOrigin("ws://127.0.0.1:8090/v1/gateway")).toBe("http://127.0.0.1:8090");
    expect(gatewayHttpOrigin("https://gw.tikk.trading")).toBeNull();
    expect(gatewayHttpOrigin(null)).toBeNull();
  });

  test("출구 IP JSON은 register_all과 비어 있지 않은 IP 목록만 통과한다", () => {
    expect(parseGatewayEgress({ ips: ["203.0.113.24"], assignment: "register_all" })).toEqual({
      ips: ["203.0.113.24"],
      assignment: "register_all",
    });
    expect(parseGatewayEgress({ ips: ["203.0.113.24", "203.0.113.25"], assignment: "register_all" })).toEqual({
      ips: ["203.0.113.24", "203.0.113.25"],
      assignment: "register_all",
    });
    for (const bad of [
      null,
      {},
      { ips: [], assignment: "register_all" },
      { ips: [""], assignment: "register_all" },
      { ips: [123], assignment: "register_all" },
      { ips: ["203.0.113.24"], assignment: "hash" },
    ]) {
      expect(parseGatewayEgress(bad)).toBeNull();
    }
  });

  test("성공 응답은 gateway로, 실패나 출처 부재는 gateway_unavailable로 물러난다", async () => {
    const okFetch = (async () => Response.json({ ips: ["203.0.113.24"], assignment: "register_all" })) as unknown as typeof fetch;
    expect(await fetchGatewayEgress("https://gw.tikk.test", okFetch)).toEqual({
      kind: "gateway",
      ips: ["203.0.113.24"],
      assignment: "register_all",
    });

    const failFetch = (async () => Response.json({ code: "not_found" }, { status: 404 })) as unknown as typeof fetch;
    expect(await fetchGatewayEgress("https://gw.tikk.test", failFetch)).toEqual({ kind: "gateway_unavailable" });

    const throwFetch = (async () => { throw new Error("network"); }) as unknown as typeof fetch;
    expect(await fetchGatewayEgress("https://gw.tikk.test", throwFetch)).toEqual({ kind: "gateway_unavailable" });
    expect(await fetchGatewayEgress(null, okFetch)).toEqual({ kind: "gateway_unavailable" });
  });
});
