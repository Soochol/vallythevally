// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { NotRealtimeBadge } from "./NotRealtimeBadge";
import { RelayLimitChip } from "./RelayLimitChip";
import { RelayLimitNotice } from "./RelayLimitNotice";

const keylessState = vi.hoisted(() => ({ value: true }));

vi.mock("./useKeylessRelay", () => ({ useKeylessRelay: () => keylessState.value }));

resetDomAfterEach();

beforeEach(() => {
  keylessState.value = true;
  useRelayLimitsStore.setState({ reasons: {} });
  useWizardStore.setState({ open: false });
});

test("키 없는 사용자의 상태 줄 칩은 한도를 보이고 누르면 설명과 키 등록 단추를 연다", () => {
  renderWithProviders(<RelayLimitChip />);
  const chip = screen.getByTestId("relay-limit-chip");
  expect(chip.textContent).toBe("실시간 · 상위 종목 100까지 · 0.1초 묶음");
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
  fireEvent.click(chip);
  const explanation = screen.getByTestId("relay-limit-explanation");
  expect(explanation.textContent).toContain("거래대금 상위 약 760종목");
  expect(explanation.textContent).toContain("호가는 10단계까지");
  expect(explanation.textContent).toContain("현재가를 5초마다 조회");
  expect(explanation.textContent).toContain("증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다");
  fireEvent.click(screen.getByRole("button", { name: "키 등록" }));
  expect(useWizardStore.getState().open).toBe(true);
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
});

test("키 사용자에게는 칩·배지·창 머리 문구가 보이지 않는다", () => {
  keylessState.value = false;
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  renderWithProviders(
    <>
      <RelayLimitChip />
      <NotRealtimeBadge code="005930" />
      <RelayLimitNotice code="005930" venue="krx" />
    </>,
  );
  expect(screen.queryByTestId("relay-limit-chip")).toBeNull();
  expect(screen.queryByTestId("not-realtime-badge")).toBeNull();
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("종목 배지는 제한된 종목에만 실시간 아님을 보인다", () => {
  useRelayLimitsStore.setState({ reasons: { "005930": "over_quota" } });
  renderWithProviders(
    <>
      <NotRealtimeBadge code="005930" />
      <NotRealtimeBadge code="000660" />
    </>,
  );
  const badges = screen.getAllByTestId("not-realtime-badge");
  expect(badges).toHaveLength(1);
  expect(badges[0]!.textContent).toBe("실시간 아님");
  expect(badges[0]!.getAttribute("data-reason")).toBe("over_quota");
});

test("창 머리 문구는 제한 이유를 우선하고, 제한이 없으면 거래소별 호가에만 통합 안내를 보인다", () => {
  const view = renderWithProviders(<RelayLimitNotice code="005930" venue="krx" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("통합 호가만 실시간입니다");
  view.rerender(<RelayLimitNotice code="005930" venue="combined" />);
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  view.rerender(<RelayLimitNotice code="005930" venue="krx" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 현재가는 5초마다 조회합니다");
});
