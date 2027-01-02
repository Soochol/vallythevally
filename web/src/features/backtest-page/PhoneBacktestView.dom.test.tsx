// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestResponse } from "../../api/generated/BacktestResponse";
import type { BacktestSource } from "../../api/generated/BacktestSource";
import type { BacktestVerdict } from "../../api/generated/BacktestVerdict";
import { createTestQueryClient } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { readDraft, writeDraft } from "./draft";
import { writeAutoRun } from "./workbench";

const runBacktestMock = vi.fn();
const fetchBacktestVerdictMock = vi.fn();
const fetchBacktestTraceMock = vi.fn();
const fetchBacktestCandidatesMock = vi.fn();
const fetchStrategiesMock = vi.fn();
const saveStrategyMock = vi.fn();

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: (el: HTMLElement) => {
      const chartEl = document.createElement("div");
      el.append(chartEl);
      return {
        addSeries: () => ({
          setData: () => {},
          applyOptions: () => {},
          setMarkers: () => {},
          createPriceLine: () => ({}),
          attachPrimitive: () => {},
          removePriceLine: () => {},
        }),
        priceScale: () => ({ applyOptions: () => {} }),
        timeScale: () => ({
          fitContent: () => {},
          setVisibleLogicalRange: () => {},
          setVisibleRange: () => {},
          applyOptions: () => {},
        }),
        applyOptions: () => {},
        resize: () => {},
        remove: () => chartEl.remove(),
      };
    },
    createSeriesMarkers: () => ({ setMarkers: () => {} }),
  };
});

vi.mock("../../api/backtest", () => ({
  runBacktest: (...args: unknown[]) => runBacktestMock(...args),
  fetchBacktestVerdict: (...args: unknown[]) => fetchBacktestVerdictMock(...args),
  fetchBacktestTrace: (...args: unknown[]) => fetchBacktestTraceMock(...args),
  fetchBacktestCandidates: (...args: unknown[]) => fetchBacktestCandidatesMock(...args),
}));

vi.mock("../../api/strategies", () => ({
  fetchStrategies: (...args: unknown[]) => fetchStrategiesMock(...args),
  fetchStrategy: vi.fn(),
  saveStrategy: (...args: unknown[]) => saveStrategyMock(...args),
  deleteStrategy: vi.fn(),
}));

import { BacktestPage } from "./BacktestPage";
import { PhoneFrame } from "../../test/phoneFrame";
import { leaveTab, returnToTab } from "../../test/tabReturn";
import { untilIdle } from "../../test/untilIdle";

const SAMPLE_SOURCE = `strategy("돌파 테스트", period="1D")
n = param(20, 10, 60, step=5, label="돌파 기간")
buy(when=close > highest(close, n))
sell(when=close < sma(close, n))
`;

function sourceMetaFor(src: string): BacktestSource {
  const lines = src.split("\n");
  const line1 = lines[0] ?? "";
  const line2 = lines[1] ?? "";
  const periodMatch = /period=("[^"]*")/.exec(line1);
  const periodLiteral = periodMatch?.[1] ?? '"1D"';
  const periodCol = line1.indexOf(periodLiteral) + 1;
  const match = /param\((\d+),/.exec(src);
  const valStr = match?.[1] ?? "20";
  const col = line2.indexOf(valStr) + 1;
  return {
    strategy: { line: 1, col: 1, endLine: 1, endCol: line1.length + 1 },
    period: periodCol > 0 ? { line: 1, col: periodCol, endLine: 1, endCol: periodCol + periodLiteral.length } : null,
    params: [
      {
        id: 0,
        name: "n",
        label: "돌파 기간",
        value: Number(valStr),
        low: 10,
        high: 60,
        step: 5,
        at: { line: 2, col, endLine: 2, endCol: col + valStr.length },
      },
    ],
  };
}

function makeResult(totalReturn: number): BacktestResult {
  const points = Array.from({ length: 40 }, (_, i) => {
    const day = new Date(Date.UTC(2024, 0, 2) + i * 7 * 86_400_000).toISOString().slice(0, 10);
    const equity = 100_000_000 * (1 + (totalReturn * i) / 39);
    return { date: day, equity, drawdown: i === 20 ? 0.08 : 0.01 };
  });
  const count = 40;
  return {
    generation: 1,
    name: "돌파 테스트",
    period: "1D",
    firstDay: points[0]!.date,
    lastDay: points.at(-1)!.date,
    stocks: 1200,
    survivorsOnly: false,
    delisted: 0,
    badges: [],
    params: [20],
    metrics: {
      startEquity: 100_000_000,
      endEquity: points.at(-1)!.equity,
      totalReturn,
      cagr: 0.18,
      maxDrawdown: 0.08,
      sharpe: 1.4,
      sortino: 1.9,
      trades: count,
      openTrades: 0,
      winRate: 0.58,
      payoffRatio: 1.5,
      profitFactor: 1.75,
      averageBarsHeld: 7,
      calmar: 2.1,
      volatility: 0.14,
      exposure: 0.55,
      turnover: 3.2,
      positions: count,
      positionWinRate: 0.58,
      expectancy: 420_000,
      averageReturn: 0.014,
      sqn: 2.2,
      averageWin: 800_000,
      averageLoss: 380_000,
      bestTrade: 0.15,
      worstTrade: -0.06,
      maxConsecutiveLosses: 3,
      longestDrawdownBars: 15,
      recoveryBars: 8,
      monthlyWinRate: 0.65,
    },
    equity: points,
    ghost: points,
    monthly: [],
    trades: [
      {
        code: "005930",
        name: "삼성전자",
        entryDate: "2024-03-04",
        entryPrice: 72_000,
        quantity: 100,
        exitDate: "2024-03-18",
        exitPrice: 77_000,
        returnPct: 6.94,
        profit: 500_000,
        reason: "signal",
        label: null,
        barsHeld: 10,
        mfePct: 8.1,
        maePct: -1.4,
      },
      {
        code: "000660",
        name: "SK하이닉스",
        entryDate: "2024-04-01",
        entryPrice: 180_000,
        quantity: 50,
        exitDate: "2024-04-12",
        exitPrice: 171_000,
        returnPct: -5.0,
        profit: -450_000,
        reason: "stop_loss",
        label: null,
        barsHeld: 8,
        mfePct: 1.2,
        maePct: -5.5,
      },
    ],
    tradeCount: count,
    columns: {
      reasons: ["signal", "stop_loss"],
      returnPct: Array(count).fill(1.4),
      profit: Array(count).fill(420_000),
      barsHeld: Array(count).fill(7),
      mfePct: Array(count).fill(4.0),
      maePct: Array(count).fill(-1.5),
      reason: Array(count).fill(0),
      regime: Array(count).fill(1),
      codes: ["005930"],
      code: Array(count).fill(0),
      entryDay: Array(count).fill(20240304),
      entryMinute: Array(count).fill(0),
      stopLossPct: 5,
      closed: count,
    },
    benchmark: {
      index: "KOSPI",
      name: "코스피",
      fromDay: points[0]!.date,
      equity: points.map((p) => ({ date: p.date, equity: p.equity * 0.92, drawdown: 0.05 })),
      totalReturn: 0.12,
      cagr: 0.08,
      excessReturn: totalReturn - 0.12,
      alpha: 0.06,
      beta: 0.8,
      correlation: 0.65,
      trackingError: 0.1,
      informationRatio: 0.9,
      upCapture: 1.1,
      downCapture: 0.6,
    },
    elapsedMs: 120,
  };
}

function renderPhone(ui: ReactNode) {
  installDomShims();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("width <"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
  const client = createTestQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/backtest"]}>
        <PhoneFrame title="백테스트">{ui}</PhoneFrame>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  runBacktestMock.mockReset();
  fetchBacktestVerdictMock.mockReset();
  fetchBacktestTraceMock.mockReset();
  fetchBacktestCandidatesMock.mockReset();
  fetchStrategiesMock.mockReset();
  saveStrategyMock.mockReset();
  writeDraft({ source: SAMPLE_SOURCE });
  writeAutoRun(true);

  const sampleMetrics = makeResult(0.32).metrics;
  fetchStrategiesMock.mockResolvedValue([]);
  saveStrategyMock.mockImplementation(async (payload: { id: string; name: string; source: string; revision: number }) => ({
    ...payload,
    updatedAt: 1_710_000_000,
  }));
  fetchBacktestVerdictMock.mockResolvedValue({
    splitDay: "2024-07-01",
    inSample: sampleMetrics,
    outOfSample: { ...sampleMetrics, cagr: 0.14, totalReturn: 0.22 },
    stressed: { ...sampleMetrics, cagr: 0.15, totalReturn: 0.25 },
    neighbors: [],
  } satisfies BacktestVerdict);
  fetchBacktestTraceMock.mockResolvedValue({
    code: "005930",
    name: "삼성전자",
    bars: [
      { date: "2024-03-04", open: 71_000, high: 73_000, low: 70_500, close: 72_000, volume: 1000 },
      { date: "2024-03-18", open: 76_000, high: 78_000, low: 75_500, close: 77_000, volume: 1200 },
    ],
    plots: [],
  });
  runBacktestMock.mockImplementation(async (req: { source: string }): Promise<BacktestResponse> => {
    const paramVal = Number(/param\((\d+),/.exec(req.source)?.[1] ?? "20");
    const totalReturn = paramVal === 45 ? 0.52 : 0.32;
    return {
      kind: "done",
      cached: false,
      source: sourceMetaFor(req.source),
      result: makeResult(totalReturn),
    };
  });
});

resetDomAfterEach();

test("폰 백테스트 결과 탭이 숫자 두 단·검증 6개 표를 보여주고 시트로 상세를 연다", async () => {
  const view = renderPhone(<BacktestPage />);

  await waitFor(() => expect(screen.getByTestId("phone-bt-verdict")).toBeTruthy());

  const kpis = screen.getByTestId("phone-bt-kpis");
  expect(kpis.querySelector('[data-kpi="total"]')?.textContent).toContain("32.0%");
  expect(kpis.querySelector('[data-kpi="mdd"]')?.textContent).toContain("−8.0%");
  expect(kpis.querySelector('[data-kpi="win"]')?.textContent).toContain("58%");
  expect(kpis.querySelector('[data-kpi="pf"]')?.textContent).toContain("1.75");

  expect(kpis.querySelector('[data-kpi="bench"]')?.textContent).toContain("코스피");
  expect(screen.getByTestId("phone-bt-verdict").textContent).toMatch(/^6개 중 \d개 통과$/);
  expect(screen.queryByRole("img", { name: "수익곡선" })).toBeNull();

  const checks = screen.getByTestId("phone-bt-checks");
  const checkButtons = within(checks).getAllByRole("button");
  expect(checkButtons).toHaveLength(6);

  fireEvent.click(checkButtons[0]!);
  const signalSheet = screen.getByTestId("phone-bt-signal-sheet");
  expect(signalSheet.textContent).toContain(checkButtons[0]!.textContent?.slice(0, 2) ?? "");
  fireEvent.click(within(signalSheet).getByRole("button", { name: "닫기" }));

  fireEvent.click(screen.getByTestId("phone-bt-strategy-trigger"));
  const strategySheet = screen.getByTestId("phone-bt-strategy-sheet");
  expect(within(strategySheet).getAllByRole("button").length).toBeGreaterThan(2);
  fireEvent.click(within(strategySheet).getByRole("button", { name: "닫기" }));

  fireEvent.click(screen.getByTestId("phone-bt-more-trigger"));
  const moreSheet = screen.getByTestId("phone-bt-more-sheet");
  fireEvent.click(within(moreSheet).getByRole("button", { name: "전체 지표 보기" }));
  expect(screen.getByTestId("phone-bt-metrics-sheet")).toBeTruthy();

  view.client.clear();
});

test("폰 백테스트 거래 탭에서 거래를 누르면 타점 상세 시트가 열린다", async () => {
  const view = renderPhone(<BacktestPage />);
  await waitFor(() => expect(screen.getByTestId("phone-bt-verdict")).toBeTruthy());

  const viewRow = screen.getByTestId("phone-view-row");
  fireEvent.click(within(viewRow).getByRole("tab", { name: "거래" }));

  const rows = screen.getAllByTestId("phone-bt-trade-row");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("SK하이닉스");
  expect(rows[1]!.textContent).toContain("삼성전자");

  fireEvent.click(within(rows[1]!).getByRole("button"));
  const tradeSheet = await screen.findByTestId("phone-bt-trade-sheet");
  expect(tradeSheet.textContent).toContain("삼성전자");
  expect(tradeSheet.textContent).toContain("2024-03-04");
  view.client.clear();
});

test("폰 백테스트 조건 탭은 읽기 전용 코드를 보여주고 파라미터 변경 후 다시 돌리기로 결과를 갱신한다", async () => {
  writeAutoRun(false);
  const view = renderPhone(<BacktestPage />);

  const viewRow = screen.getByTestId("phone-view-row");
  fireEvent.click(within(viewRow).getByRole("tab", { name: "조건" }));
  fireEvent.click(screen.getByTestId("phone-bt-rerun"));

  await waitFor(() => expect(screen.getByTestId("phone-bt-kpis").textContent).toContain("32.0%"));

  fireEvent.click(within(viewRow).getByRole("tab", { name: "조건" }));

  const codePre = screen.getByTestId("phone-bt-readonly-code");
  expect(codePre.tagName).toBe("PRE");
  expect(codePre.textContent).toContain("param(20, 10, 60");
  expect(document.querySelector("textarea")).toBeNull();
  expect(screen.getByText("코드는 PC에서 고칠 수 있습니다. 여기서는 값만 바꿉니다.")).toBeTruthy();

  const slider = within(screen.getByTestId("phone-bt-params")).getByRole("slider", { name: "돌파 기간" });
  fireEvent.change(slider, { target: { value: "45" } });
  expect(screen.getByTestId("phone-bt-readonly-code").textContent).toContain("param(45, 10, 60");

  fireEvent.click(screen.getByTestId("phone-bt-rerun"));

  await waitFor(() => {
    expect(screen.getByTestId("phone-bt-kpis").querySelector('[data-kpi="total"]')?.textContent).toContain("52.0%");
  });
  const lastCall = runBacktestMock.mock.calls.at(-1)?.[0] as { source: string } | undefined;
  expect(lastCall?.source).toContain("param(45, 10, 60");
  view.client.clear();
});

test("자동 실행이 켜진 상태에서도 조건 탭 파라미터 변경 후 다시 돌리기로 새 결과를 받는다", async () => {
  writeAutoRun(true);
  const view = renderPhone(<BacktestPage />);
  await waitFor(() => expect(screen.getByTestId("phone-bt-kpis").textContent).toContain("32.0%"));

  const viewRow = screen.getByTestId("phone-view-row");
  fireEvent.click(within(viewRow).getByRole("tab", { name: "조건" }));

  const slider = within(screen.getByTestId("phone-bt-params")).getByRole("slider", { name: "돌파 기간" });
  fireEvent.change(slider, { target: { value: "45" } });
  fireEvent.click(screen.getByTestId("phone-bt-rerun"));

  await waitFor(() => {
    expect(screen.getByTestId("phone-bt-kpis").querySelector('[data-kpi="total"]')?.textContent).toContain("52.0%");
  });
  view.client.clear();
});

test("조건 탭에서 파라미터 슬라이더를 바꾼 뒤 더 보기 시트에서 봉 주기를 바꾸거나 저장해도 슬라이더 편집이 유지된다", async () => {
  writeAutoRun(false);
  const view = renderPhone(<BacktestPage />);

  const viewRow = screen.getByTestId("phone-view-row");
  fireEvent.click(within(viewRow).getByRole("tab", { name: "조건" }));
  fireEvent.click(screen.getByTestId("phone-bt-rerun"));
  await waitFor(() => expect(screen.getByTestId("phone-bt-kpis").textContent).toContain("32.0%"));

  fireEvent.click(within(viewRow).getByRole("tab", { name: "조건" }));
  const slider = within(screen.getByTestId("phone-bt-params")).getByRole("slider", { name: "돌파 기간" });
  fireEvent.change(slider, { target: { value: "45" } });
  expect(screen.getByTestId("phone-bt-readonly-code").textContent).toContain("param(45, 10, 60");

  fireEvent.click(screen.getByTestId("phone-bt-more-trigger"));
  const moreSheet = screen.getByTestId("phone-bt-more-sheet");
  fireEvent.click(within(moreSheet).getByRole("button", { name: "전략 저장" }));
  await waitFor(() => {
    expect(saveStrategyMock).toHaveBeenCalled();
    expect(moreSheet.textContent).toContain("저장했습니다");
  });
  expect((saveStrategyMock.mock.calls[0]?.[0] as { source: string }).source).toContain("param(45, 10, 60");

  fireEvent.click(within(moreSheet).getByRole("button", { name: "주" }));
  await waitFor(() => {
    expect(moreSheet.textContent).not.toContain("저장했습니다");
  });
  fireEvent.click(within(moreSheet).getByRole("button", { name: "닫기" }));

  const updatedCode = screen.getByTestId("phone-bt-readonly-code").textContent ?? "";
  expect(updatedCode).toContain('period="1W"');
  expect(updatedCode).toContain("param(45, 10, 60");
  expect((within(screen.getByTestId("phone-bt-params")).getByRole("slider", { name: "돌파 기간" }) as HTMLInputElement).value).toBe("45");
  view.client.clear();
});

test("조건검색에서 가져온 전략을 휴대폰에서 저장해도 출처가 남는다", async () => {
  const origin = { screenId: "high", name: "신고가 조건", fingerprint: "f1", source: SAMPLE_SOURCE, leftOut: [] };
  writeDraft({ source: SAMPLE_SOURCE, origin });
  const view = renderPhone(<BacktestPage />);

  fireEvent.click(screen.getByTestId("phone-bt-more-trigger"));
  fireEvent.click(within(screen.getByTestId("phone-bt-more-sheet")).getByRole("button", { name: "전략 저장" }));
  await waitFor(() => expect(saveStrategyMock).toHaveBeenCalled());
  expect(saveStrategyMock.mock.calls[0]?.[0]).toMatchObject({ origin });
  view.client.clear();
});

test("전략 시트를 연 채 돌아오면 다른 탭이 고친 목록이 한 번의 요청으로 보이고, 닫혀 있으면 요청하지 않으며 고치던 코드는 그대로다", async () => {
  const saved = (name: string) => ({ id: "st-1", name, lastRun: null, revision: 1, updatedAt: 100, compiles: true });
  fetchStrategiesMock.mockResolvedValue([saved("돌파")]);
  renderPhone(<BacktestPage />);
  await waitFor(() => expect(screen.getByTestId("phone-bt-verdict")).toBeTruthy());
  leaveTab();
  returnToTab();
  await act(() => untilIdle());
  expect(fetchStrategiesMock).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId("phone-bt-strategy-trigger"));
  const sheet = screen.getByTestId("phone-bt-strategy-sheet");
  expect(await within(sheet).findByText("돌파")).toBeTruthy();
  expect(fetchStrategiesMock).toHaveBeenCalledTimes(1);
  leaveTab();
  fetchStrategiesMock.mockResolvedValue([saved("눌림")]);
  returnToTab();
  expect(await within(sheet).findByText("눌림")).toBeTruthy();
  expect(fetchStrategiesMock).toHaveBeenCalledTimes(2);
  expect(readDraft().source).toBe(SAMPLE_SOURCE);
});
