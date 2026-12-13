import { afterEach, expect, test, vi } from "vitest";
import { useOutageStore } from "./outage/outageStore";
import { resetSourceHealth } from "./outage/sourceHealth";
import { useServerClock } from "./serverClock";
import { getJson } from "./http";

afterEach(() => {
  vi.unstubAllGlobals();
  useOutageStore.setState({ outage: null, recoveries: 0 });
  useServerClock.setState({ serverTimeOrigin: null });
  resetSourceHealth();
});

const outageBody = { error: { code: "kiwoom_unavailable", message: "m", reason: "upstream_maintenance", retryAt: null, manualActionRequired: false } };
const respond = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

test("점검 중 시세 조회와 함께 도는 문서 목록 성공이 닫은 시세 중단 배너를 되살리지 않는다", async () => {
  respond(503, outageBody);
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toBeDefined();
  useOutageStore.getState().dismissOutage();
  const since = useOutageStore.getState().outage!.since;
  respond(200, []);
  await getJson("/api/layouts");
  expect(useOutageStore.getState().outage).not.toBeNull();
  respond(503, outageBody);
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toBeDefined();
  expect(useOutageStore.getState().outage).toMatchObject({ since, dismissed: true });
});

test("증권사에 닿는 경로가 성공하면 시세 중단을 푼다", async () => {
  respond(503, outageBody);
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toBeDefined();
  respond(200, []);
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().outage).toBeNull();
});
