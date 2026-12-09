// @vitest-environment happy-dom
import { fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { OrderStatusBar } from "./OrderStatusBar";
import { UNRESOLVED_BAND_TEXT, UNRESOLVED_FORBIDDEN_WORDS } from "./unresolvedText";

resetDomAfterEach();

const noop = () => undefined;

function mount(props: { blocked: boolean; engineChecks?: boolean; onReconcile?: () => void }) {
  renderWithProviders(<OrderStatusBar status={null} queued={0} blocked={props.blocked} engineChecks={props.engineChecks ?? false} onUndo={noop} onReconcile={props.onReconcile ?? noop} onDismiss={noop} />);
}

test("울타리 띠는 새 주문을 막았고 취소는 된다고 알리며 증권사 이름·점검 표현이 없다", () => {
  mount({ blocked: true, engineChecks: true });
  const text = screen.getByTestId("order-status").textContent ?? "";
  expect(text).toContain(UNRESOLVED_BAND_TEXT);
  expect(text).toContain("취소는 할 수 있습니다");
  expect(text).not.toMatch(UNRESOLVED_FORBIDDEN_WORDS);
});

test("엔진 길 계좌에는 조회로 확인 단추가 없고 게이트웨이 길에는 남는다", () => {
  const onReconcile = vi.fn();
  mount({ blocked: true, engineChecks: true, onReconcile });
  expect(screen.queryByRole("button", { name: "조회로 확인" })).toBeNull();
});

test("게이트웨이 길 계좌는 조회로 확인 단추로 해제한다", () => {
  const onReconcile = vi.fn();
  mount({ blocked: true, onReconcile });
  fireEvent.click(screen.getByRole("button", { name: "조회로 확인" }));
  expect(onReconcile).toHaveBeenCalledTimes(1);
});

test("엔진 길 계좌는 울타리가 풀리면 끝난 결과 모름 상태 문구를 더 보이지 않는다", () => {
  renderWithProviders(<OrderStatusBar status={{ tone: "warn", text: "결과를 확인하지 못했습니다", unknown: true }} queued={0} blocked={false} engineChecks onUndo={noop} onReconcile={noop} onDismiss={noop} />);
  expect(screen.queryByTestId("order-status")).toBeNull();
});

test("막히지 않았으면 띠가 없다", () => {
  mount({ blocked: false });
  expect(screen.queryByTestId("order-status")).toBeNull();
});

test("한도로 다시 받는 동안은 갱신 중만 알리고 다시 시도 단추와 증권사 이름·점검 표현이 없다", () => {
  renderWithProviders(<OrderStatusBar status={null} queued={0} blocked={false} dataProblem={{ kind: "refreshing", label: "잔고 갱신 중", staleSince: null, ordersStale: false, retry: noop }} onUndo={noop} onReconcile={noop} onDismiss={noop} />);
  const text = screen.getByTestId("order-status").textContent ?? "";
  expect(text).toBe("잔고 갱신 중");
  expect(text).not.toMatch(UNRESOLVED_FORBIDDEN_WORDS);
  expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
});
