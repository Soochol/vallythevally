// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../../test/domSetup";
import { TradesTable } from "../BacktestDetails";
import { DEFAULT_VIEW } from "../trades";

beforeEach(() => installDomShims());
resetDomAfterEach();

test("거래가 있던 표에 거래 없는 결과가 와도 그리기가 깨지지 않는다", () => {
  const trade = { code: "005930", name: "삼성전자", entryDate: "2025-01-02", entryPrice: 1, quantity: 1, exitDate: "2025-01-03", exitPrice: 2, profit: 1, returnPct: 1, reason: "signal" as const, label: null, barsHeld: 1, mfePct: 0, maePct: 0 };
  const props = (trades: (typeof trade)[]) => ({ result: { trades, tradeCount: trades.length } as never, listed: trades, counts: [], view: DEFAULT_VIEW, onView: () => undefined, selected: null, onSelect: () => undefined, month: null, onClearMonth: () => undefined, stepper: { current: null } });
  const { rerender, container } = render(<TradesTable {...props([trade])} />);
  rerender(<TradesTable {...props([])} />);
  expect(container.textContent).toContain("거래가 없습니다.");
  rerender(<TradesTable {...props([trade])} />);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
});
