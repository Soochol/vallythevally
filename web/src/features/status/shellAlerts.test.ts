import { expect, test, vi } from "vitest";
import { NO_STOPS } from "../../stores/realtimeStops";
import { accountSwitchedAlert, byUrgency, ipAlert, ordersAlert, overflowAlert, realtimeAlert, slowAlert, updateAlert } from "./shellAlerts";

const online = { browserOffline: false, canOrder: true };

test("경고는 급한 것부터 놓이고 없는 것은 빠지며 overflow는 항상 마지막이다", () => {
  const alerts = byUrgency([
    overflowAlert({ used: 12, keyCount: 1, overflowCodes: ["005930"] }),
    realtimeAlert(NO_STOPS, online),
    null,
    slowAlert("응답이 늦어지고 있습니다"),
    ipAlert([]),
    ordersAlert(["005930"]),
  ]);
  expect(alerts.map((alert) => alert.id)).toEqual(["orders", "ip", "realtime", "slow", "overflow"]);
});

test("실시간 멈춤 설명은 주문할 수 있을 때만 주문을 말하고, 인터넷이 끊기면 그것부터 알린다", () => {
  expect(realtimeAlert(NO_STOPS, online).text).toContain("주문은 할 수 있습니다");
  expect(realtimeAlert(NO_STOPS, { ...online, canOrder: false }).text).not.toContain("주문");
  expect(realtimeAlert(NO_STOPS, { ...online, browserOffline: true }).text).toContain("인터넷에 연결되어 있지 않습니다");
});

test("slowAlert는 시세 응답 지연 경고 문구와 제목을 만든다", () => {
  const alert = slowAlert("시세 응답이 5초 이상 늦습니다");
  expect(alert).toEqual({
    id: "slow",
    tone: "warning",
    label: "시세 응답 지연",
    title: "시세 응답이 늦습니다",
    text: "시세 응답이 5초 이상 늦습니다",
    meta: null,
    symbols: null,
    reconnecting: false,
    action: null,
  });
});

test("새 버전 안내는 멈춘 시세보다 앞서고 새로 고침 동작을 준다", () => {
  const alert = updateAlert("feed");
  expect(alert.title).toBe("새 버전이 나왔습니다");
  expect(alert.action?.label).toBe("새로 고침");
  expect(updateAlert("screen").title).toBe("화면 일부를 받지 못했습니다");
  expect(byUrgency([realtimeAlert(NO_STOPS, online), alert]).map(({ id }) => id)).toEqual(["update", "realtime"]);
});

test("ipAlert는 실시간이 살아 있는지에 따라 전체 중단 문구와 부분 계좌 문구를 나눈다", () => {
  expect(ipAlert([]).text).toBe("실시간 시세가 멈췄고 주문도 할 수 없습니다.");
  expect(ipAlert([], true).text).toBe("허용 IP가 등록되지 않은 증권사 계좌는 연결할 수 없습니다.");
});

test("overflowAlert는 못 보는 종목 수·사용 중 요약·종목 목록과 계좌 연결 동작을 담는다", () => {
  const alert = overflowAlert({ used: 12, keyCount: 1, overflowCodes: ["005930", "000660"] });
  expect(alert.id).toBe("overflow");
  expect(alert.tone).toBe("warning");
  expect(alert.label).toBe("실시간으로 못 보는 종목 2");
  expect(alert.title).toBe("실시간으로 못 보는 종목 2개");
  expect(alert.text).toBe("실시간은 198종목까지입니다. 키움 계좌를 더 연결하면 늘어납니다");
  expect(alert.meta).toBe("12 / 198종목 사용 중");
  expect(alert.symbols).toEqual({
    label: "실시간으로 못 보는 종목 2개",
    codes: ["005930", "000660"],
    showTime: false,
  });
  expect(alert.reconnecting).toBe(false);
  expect(alert.action?.label).toBe("계좌 연결");
});

test("계정 바뀜 알림은 새 기기 확인 다음, 주문 막힘 뒤에 놓이고 확인하면 닫힌다", () => {
  const dismiss = vi.fn();
  const alert = accountSwitchedAlert(dismiss);
  expect(byUrgency([ipAlert([]), alert, ordersAlert([])]).map(({ id }) => id)).toEqual(["orders", "account", "ip"]);
  alert.action?.run();
  expect(dismiss).toHaveBeenCalledOnce();
});
