// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const calls: string[] = [];
const server = { failing: false };
vi.mock("../../api/backtest", () => ({
  runBacktest: async (request: { source: string }) => {
    calls.push(request.source);
    if (server.failing) throw new Error("conflict");
    return { kind: "done", cached: false, source: request.source, result: { generation: 7, metrics: { totalReturn: 0.1 }, equity: [{ date: "2024-01-02", equity: 1, drawdown: 0 }, { date: "2024-01-03", equity: 2, drawdown: 0 }] } };
  },
}));

import { TradesTable } from "./BacktestDetails";
import { TemplateGallery } from "./Guides";
import { isMinute, TEMPLATES } from "./templates";
import { DEFAULT_VIEW } from "./trades";

beforeEach(() => installDomShims());
resetDomAfterEach();

const settle = async () => {
  for (let i = 0; i < 50; i++) await act(async () => await Promise.resolve());
};

test("편집기 결과보다 새 세대로 미리 돌린 곡선은 그대로 보이고 다시 열어도 다시 돌리지 않는다", async () => {
  const daily = TEMPLATES.filter((t) => !isMinute(t)).length;
  const { unmount } = render(<TemplateGallery busy={false} generation={0} onPick={() => undefined} onClose={() => undefined} />);
  await settle();
  expect(calls).toHaveLength(daily);
  expect(screen.queryAllByText("미리 돌리는 중…")).toHaveLength(0);
  unmount();
  render(<TemplateGallery busy={false} generation={7} onPick={() => undefined} onClose={() => undefined} />);
  await settle();
  expect(calls).toHaveLength(daily);
  render(<TemplateGallery busy={false} generation={8} onPick={() => undefined} onClose={() => undefined} />);
  await settle();
  expect(calls).toHaveLength(daily * 2);
});

test("거래가 있던 표에 거래 없는 결과가 와도 그리기가 깨지지 않는다", () => {
  const trade = { code: "005930", name: "삼성전자", entryDate: "2025-01-02", entryPrice: 1, quantity: 1, exitDate: "2025-01-03", exitPrice: 2, profit: 1, returnPct: 1, reason: "signal" as const, label: null, barsHeld: 1, mfePct: 0, maePct: 0 };
  const props = (trades: (typeof trade)[]) => ({ result: { trades, tradeCount: trades.length } as never, listed: trades, counts: [], view: DEFAULT_VIEW, onView: () => undefined, selected: null, onSelect: () => undefined, month: null, onClearMonth: () => undefined, stepper: { current: null } });
  const { rerender, container } = render(<TradesTable {...props([trade])} />);
  rerender(<TradesTable {...props([])} />);
  expect(container.textContent).toContain("거래가 없습니다.");
  rerender(<TradesTable {...props([trade])} />);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
});

test("다시 돌리는 동안에는 지난 실패 문구를 지운다", async () => {
  server.failing = true;
  const { rerender } = render(<TemplateGallery busy={false} generation={100} onPick={() => undefined} onClose={() => undefined} />);
  await settle();
  expect(screen.queryAllByText(/미리 돌리지 못했습니다/).length).toBeGreaterThan(0);
  server.failing = false;
  rerender(<TemplateGallery busy={true} generation={100} onPick={() => undefined} onClose={() => undefined} />);
  expect(screen.queryAllByText(/미리 돌리지 못했습니다/)).toHaveLength(0);
  rerender(<TemplateGallery busy={false} generation={100} onPick={() => undefined} onClose={() => undefined} />);
  await settle();
  expect(screen.queryAllByText(/미리 돌리지 못했습니다/)).toHaveLength(0);
});
