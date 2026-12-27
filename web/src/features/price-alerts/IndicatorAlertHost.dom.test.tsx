// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { soundAlert } from "../../stores/alertSound";
import { unseenAlertTitle } from "../../stores/alertTitle";
import { claimIndicatorHits, takeUnannouncedRings, useIndicatorAlertsStore, type NamedIndicatorHit } from "../../stores/indicatorAlerts";
import { resetDomAfterEach } from "../../test/domSetup";
import { fakeWebLocks } from "../../test/fakeWebLocks";
import { receivedAlerts } from "../alert-center/receivedAlerts";
import { AlertBanner } from "./AlertBanner";
import { useBrowserNoticeStore } from "./browserNotice";
import { IndicatorAlertHost, QUIET_MS } from "./IndicatorAlertHost";
import { clearRinging } from "./ringing";

vi.mock("../../stores/alertSound", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../stores/alertSound")>()), soundAlert: vi.fn() }));

resetDomAfterEach();

const NOW = Date.parse("2026-12-24T10:00:00+09:00");
const hit = (t: number): NamedIndicatorHit => ({ symbol: "005930", name: "삼성전자", period: "1m", indicator: "golden", label: `골든 ${t}`, t });
const notices: { title: string; body: string; tag: string }[] = [];

class FakeNotification {
  static permission = "granted";
  onclick: (() => void) | null = null;
  constructor(title: string, { body, tag }: { body: string; tag: string }) {
    notices.push({ title, body, tag });
  }
  close() {}
}

const ring = (from: number, count: number) => act(() => claimIndicatorHits(Array.from({ length: count }, (_, i) => hit(from + i))));
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const mount = () => render(<MemoryRouter><IndicatorAlertHost /><AlertBanner /></MemoryRouter>);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(navigator, "locks", "get").mockReturnValue(fakeWebLocks().locks);
  vi.stubGlobal("Notification", FakeNotification);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  useBrowserNoticeStore.setState({ on: true });
  localStorage.clear();
  useIndicatorAlertsStore.setState({ rings: [], unannounced: [] });
  takeUnannouncedRings();
  notices.length = 0;
  vi.mocked(soundAlert).mockClear();
});

afterEach(() => {
  clearRinging();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("한 번에 20개가 울리면 소리·배너·브라우저 알림은 하나이고 받은 알림에는 20개가 남는다", async () => {
  mount();
  await ring(0, 20);
  expect(soundAlert).toHaveBeenCalledTimes(1);
  expect(screen.getAllByTestId("indicator-alert-banner")).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain("삼성전자 골든 19");
  expect(screen.getByRole("alert").textContent).toContain("1분봉, 이어서 19건 더 울림");
  expect(notices).toEqual([{ title: "삼성전자 골든 19", body: "1분봉, 이어서 19건 더 울림", tag: notices[0]!.tag }]);
  expect(unseenAlertTitle.get()).toBe("삼성전자 골든 19");
  const items = receivedAlerts({ alerts: [], rings: [], indicatorRings: useIndicatorAlertsStore.getState().rings, inbox: undefined });
  expect(items.filter((item) => item.kind === "indicator" && item.unseen)).toHaveLength(20);
});

test("1초 뒤의 묶음은 소리를 다시 내지 않고 같은 브라우저 알림을 바꾸며, 2초가 지나면 새로 알린다", async () => {
  mount();
  await ring(0, 3);
  await later(1_000);
  await ring(3, 2);
  expect(soundAlert).toHaveBeenCalledTimes(1);
  expect(new Set(notices.map((notice) => notice.tag)).size).toBe(1);
  expect(notices.at(-1)!.body).toBe("1분봉, 이어서 4건 더 울림");
  await later(QUIET_MS - 1_000);
  await ring(5, 1);
  expect(soundAlert).toHaveBeenCalledTimes(2);
  expect(new Set(notices.map((notice) => notice.tag)).size).toBe(2);
  expect(notices.at(-1)!.body).toBe("1분봉, 누르면 차트가 열립니다");
});

test("울리는 화면 조각이 늦게 와도 그 사이에 맞은 알림을 놓치지 않는다", async () => {
  await ring(0, 2);
  expect(soundAlert).not.toHaveBeenCalled();
  mount();
  await later(0);
  expect(soundAlert).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("이어서 1건 더 울림");
});
