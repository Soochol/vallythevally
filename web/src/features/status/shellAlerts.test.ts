import { expect, test } from "vitest";
import { NO_STOPS } from "../../stores/realtimeStops";
import { byUrgency, ipAlert, ordersAlert, realtimeAlert } from "./shellAlerts";

const online = { browserOffline: false, canOrder: true };

test("경고는 급한 것부터 놓이고 없는 것은 빠진다", () => {
  const alerts = byUrgency([realtimeAlert(NO_STOPS, online), null, ipAlert([]), ordersAlert(["005930"])]);
  expect(alerts.map((alert) => alert.id)).toEqual(["orders", "ip", "realtime"]);
});

test("실시간 멈춤 설명은 주문할 수 있을 때만 주문을 말하고, 인터넷이 끊기면 그것부터 알린다", () => {
  expect(realtimeAlert(NO_STOPS, online).text).toContain("주문은 할 수 있습니다");
  expect(realtimeAlert(NO_STOPS, { ...online, canOrder: false }).text).not.toContain("주문");
  expect(realtimeAlert(NO_STOPS, { ...online, browserOffline: true }).text).toContain("인터넷에 연결되어 있지 않습니다");
});
