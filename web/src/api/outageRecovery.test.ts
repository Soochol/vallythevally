import { afterEach, expect, test, vi } from "vitest";
import { useOutageStore } from "../features/status/outageStore";
import { resetSourceHealth, SOURCE_HEALTH_HEADER } from "../features/status/sourceHealth";
import { useServerClock } from "../stores/serverClock";
import { getJson, sendJson } from "./http";

afterEach(() => {
  vi.unstubAllGlobals();
  useOutageStore.setState({ outage: null, recoveries: 0 });
  useServerClock.setState({ serverTimeOrigin: null });
  resetSourceHealth();
});

const outageBody = { error: { code: "kiwoom_unavailable", message: "m", reason: "upstream_maintenance", retryAt: 1_800_000_120, manualActionRequired: false } };
const respond = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

async function failBalanceOnce(): Promise<void> {
  respond(502, outageBody);
  await expect(getJson("/api/account/balance")).rejects.toBeDefined();
  expect(useOutageStore.getState().outage).not.toBeNull();
}

test("잔고 조회가 점검으로 실패해 켜진 시세 중단은 다른 시세 조회가 성공하면 걷힌다", async () => {
  await failBalanceOnce();
  respond(200, []);
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().outage).toBeNull();
});

test("주문 성공도 시세 중단을 걷는다", async () => {
  await failBalanceOnce();
  respond(200, {});
  await sendJson("POST", "/api/trading/commands/place", "{}");
  expect(useOutageStore.getState().outage).toBeNull();
});

test("레이아웃 같은 저장 문서 조회의 성공은 시세 중단을 걷지 않는다", async () => {
  await failBalanceOnce();
  respond(200, []);
  await getJson("/api/layouts");
  await getJson("/api/watchlists");
  expect(useOutageStore.getState().outage).not.toBeNull();
});

test("저장 자료로 보여 주는 중단은 다른 조회의 성공으로 걷지 않는다", async () => {
  useOutageStore.getState().reportOutage(1_800_000_000, null, true);
  respond(200, []);
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().outage).not.toBeNull();
  expect(useOutageStore.getState().recoveries).toBe(0);
});

test("점검 응답을 받은 요청은 같은 순간에 걷지 않는다", async () => {
  respond(502, outageBody);
  await expect(getJson("/api/quotes?symbols=005930")).rejects.toBeDefined();
  expect(useOutageStore.getState().outage).not.toBeNull();
});

test("복구 중 표시가 붙은 시세 응답은 복구 횟수를 올리고 시세 중단도 걷는다", async () => {
  await failBalanceOnce();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200, headers: { [SOURCE_HEALTH_HEADER]: "primary=recovering" } })));
  await getJson("/api/quotes?symbols=005930");
  expect(useOutageStore.getState().recoveries).toBe(1);
  expect(useOutageStore.getState().outage).toBeNull();
});
