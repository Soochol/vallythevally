// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { silenceAlerts, soundAlert } from "../../stores/alertSound";
import { unseenAlertTitle } from "../../stores/alertTitle";
import { claimIndicatorHits, takeUnannouncedRings, useIndicatorAlertsStore } from "../../stores/indicatorAlerts";
import type { RungAlert } from "../../stores/priceAlerts";
import { useUiStore } from "../../stores/ui";
import { resetDomAfterEach } from "../../test/domSetup";
import { fakeWebLocks } from "../../test/fakeWebLocks";
import { announce } from "./announce";
import { IndicatorAlertHost } from "./IndicatorAlertHost";
import { PriceAlertHost } from "./PriceAlertHost";
import { clearRinging } from "./ringing";

const played = vi.hoisted(() => vi.fn());
vi.mock("../../stores/eventSound", async (original) => ({ ...(await original<typeof import("../../stores/eventSound")>()), playEventSound: played }));

resetDomAfterEach();

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-24T10:00:00+09:00") });
  vi.spyOn(navigator, "locks", "get").mockReturnValue(fakeWebLocks().locks);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  localStorage.clear();
  useIndicatorAlertsStore.setState({ rings: [], unannounced: [] });
  takeUnannouncedRings();
  useUiStore.setState((s) => ({ prefs: { ...s.prefs, sounds: { ...s.prefs.sounds, priceAlert: true, alertRepeat: "until-seen" } } }));
  played.mockClear();
});

afterEach(() => {
  silenceAlerts();
  clearRinging();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const hosts = (shown: { price: boolean; indicator: boolean }) => (
  <MemoryRouter>
    {shown.price && <PriceAlertHost />}
    {shown.indicator && <IndicatorAlertHost />}
  </MemoryRouter>
);

const BOTH = { price: true, indicator: true };
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const ringIndicator = () => act(() => claimIndicatorHits([{ symbol: "005930", name: "삼성전자", period: "1m", indicator: "golden", label: "골든", t: 1 }]));

const reached = { id: "a1", code: "005930", name: "삼성전자", side: "up", price: 70_500 } as RungAlert;
const ringPrice = () =>
  act(() =>
    announce({
      ringings: [{ kind: "price", alert: reached, trail: [] }],
      sound: () => soundAlert(reached, () => true),
      title: "삼성전자 70,500원 도달",
      notice: () => {},
    }),
  );

test("가격 알림 화면 조각이 사라져도 지표 알림의 소리와 탭 제목은 남는다", async () => {
  const screen = render(hosts(BOTH));
  await ringIndicator();
  screen.rerender(hosts({ price: false, indicator: true }));
  expect(unseenAlertTitle.get()).toBe("삼성전자 골든");
  await later(4_000);
  expect(played).toHaveBeenCalledTimes(2);
});

test("지표 알림 화면 조각이 사라져도 가격 알림의 소리와 탭 제목은 남는다", async () => {
  const screen = render(hosts(BOTH));
  await ringPrice();
  screen.rerender(hosts({ price: true, indicator: false }));
  expect(unseenAlertTitle.get()).toBe("삼성전자 70,500원 도달");
  await later(4_000);
  expect(played).toHaveBeenCalledTimes(2);
});

test("둘 다 울린 뒤 한쪽이 사라지면 그쪽 소리만 멎고 탭 제목은 남은 쪽 것으로 돌아간다", async () => {
  const screen = render(hosts(BOTH));
  await ringPrice();
  await later(1_000);
  await ringIndicator();
  screen.rerender(hosts({ price: true, indicator: false }));
  expect(unseenAlertTitle.get()).toBe("삼성전자 70,500원 도달");
  await later(60_000);
  expect(played).toHaveBeenCalledTimes(4);
  screen.rerender(hosts({ price: false, indicator: false }));
  expect(unseenAlertTitle.get()).toBeNull();
});
