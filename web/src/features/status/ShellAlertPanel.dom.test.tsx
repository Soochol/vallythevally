// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { symbolInfoQuery } from "../../api/queries";
import { useSelectionStore } from "../../stores/selection";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { NO_STOPS } from "../../stores/realtimeStops";
import { ShellAlertPanel } from "./ShellAlertPanel";
import { overflowAlert, realtimeAlert, slowAlert } from "./shellAlerts";

resetDomAfterEach();

beforeEach(() => {
  stubFetch(() => undefined);
  useSelectionStore.setState({ dialog: null });
});

test("overflow 경고 팝오버는 설명·사용량·못 보는 종목 이름·계좌 연결 버튼을 보이고, 버튼을 누르면 닫히고 계좌 설정을 연다", () => {
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery("005930").queryKey, { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true });
  client.setQueryData(symbolInfoQuery("000660").queryKey, { code: "000660", name: "SK하이닉스", kind: "common", market: "kospi", nxtEnabled: true });
  const onClose = vi.fn();
  const alert = overflowAlert({ used: 12, keyCount: 1, overflowCodes: ["005930", "000660"] });

  renderWithProviders(<ShellAlertPanel alerts={[alert]} onClose={onClose} />, { client });

  expect(screen.getByText("실시간으로 못 보는 종목 2개", { selector: ".pop-frame-title" })).toBeTruthy();
  expect(screen.getByText("실시간은 198종목까지입니다. 키움 계좌를 더 연결하면 늘어납니다")).toBeTruthy();
  expect(screen.getByTestId("shell-alert-meta").textContent).toBe("12 / 198종목 사용 중");

  const group = screen.getByTestId("shell-alert-stopped");
  expect(within(group).getByText("실시간으로 못 보는 종목 2개")).toBeTruthy();
  expect(within(group).getByText("삼성전자")).toBeTruthy();
  expect(within(group).getByText("SK하이닉스")).toBeTruthy();
  expect(group.textContent).not.toContain("값");

  fireEvent.click(screen.getByRole("button", { name: "계좌 연결" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "kiwoom" } });
  client.clear();
});

test("slow 경고 팝오버는 지연 제목과 본문만 보이고 종목 목록이나 메타가 없다", () => {
  const alert = slowAlert("시세 응답이 평소보다 늦습니다");
  renderWithProviders(<ShellAlertPanel alerts={[alert]} onClose={() => {}} />);

  expect(screen.getByText("시세 응답이 늦습니다")).toBeTruthy();
  expect(screen.getByText("시세 응답이 평소보다 늦습니다")).toBeTruthy();
  expect(screen.queryByTestId("shell-alert-meta")).toBeNull();
  expect(screen.queryByTestId("shell-alert-stopped")).toBeNull();
});

test("realtime 경고 팝오버는 멈춘 종목 묶음을 보인다", () => {
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery("005930").queryKey, { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true });
  const alert = realtimeAlert({ ...NO_STOPS, symbols: ["005930"] }, { browserOffline: false, canOrder: true });

  renderWithProviders(<ShellAlertPanel alerts={[alert]} onClose={() => {}} />, { client });

  const group = screen.getByTestId("shell-alert-stopped");
  expect(within(group).getByText("멈춘 종목 1개")).toBeTruthy();
  expect(within(group).getByText("삼성전자")).toBeTruthy();
  client.clear();
});
