import { afterEach, expect, test, vi } from "vitest";
import { useOutageStore } from "../features/status/outageStore";
import { resetSourceHealth } from "../features/status/sourceHealth";
import { useServerClock } from "../stores/serverClock";
import { getJson } from "./http";

afterEach(() => {
  vi.unstubAllGlobals();
  useOutageStore.setState({ outage: null, recoveries: 0 });
  useServerClock.setState({ serverTimeOrigin: null });
  resetSourceHealth();
});

const outageBody = { error: { code: "kiwoom_unavailable", message: "m", reason: "upstream_maintenance", retryAt: null, manualActionRequired: false } };
const respond = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

test("점검 중 미체결 조회와 함께 도는 로컬 주문 명령 목록 성공이 닫은 시세 중단 배너를 되살리지 않는다", async () => {
  respond(503, outageBody);
  await expect(getJson("/api/trading/open-orders")).rejects.toBeDefined();
  useOutageStore.getState().dismissOutage();
  const since = useOutageStore.getState().outage!.since;
  respond(200, { accountRef: "a", blocked: false, commands: [] });
  await getJson("/api/trading/commands");
  expect(useOutageStore.getState().outage).not.toBeNull();
  respond(503, outageBody);
  await expect(getJson("/api/trading/open-orders")).rejects.toBeDefined();
  expect(useOutageStore.getState().outage).toMatchObject({ since, dismissed: true });
});

test("증권사에 닿는 경로가 성공하면 시세 중단을 푼다", async () => {
  respond(503, outageBody);
  await expect(getJson("/api/trading/open-orders")).rejects.toBeDefined();
  respond(200, { accountRef: "a", orders: [] });
  await getJson("/api/trading/open-orders");
  expect(useOutageStore.getState().outage).toBeNull();
});
