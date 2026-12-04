// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { beforeEach, expect, test } from "vitest";
import type { EtfAccumulation } from "../../api/generated/EtfAccumulation";
import type { EtfChanges } from "../../api/generated/EtfChanges";
import type { EtfFlowRanking } from "../../api/generated/EtfFlowRanking";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfFundList } from "../../api/generated/EtfFundList";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import type { EtfHistory } from "../../api/generated/EtfHistory";
import type { EtfSharesSeries } from "../../api/generated/EtfSharesSeries";
import { useSelectionStore } from "../../stores/selection";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { EtfPage } from "./EtfPage";

const FUND_444200: EtfFundSummary = {
  code: "444200",
  name: "KODEX AI반도체",
  issuer: "삼성",
  style: "active",
  benchmark: "AI반도체",
  holdingsCount: 4,
  top5WeightBps: 8500,
  effectiveHoldings: 3.5,
  status: { source: "collected", holdingsAsOf: "2026-11-18", lastAttemptAt: null, refreshFailed: false },
  recentActivity: null,
  latestAumWon: 500_000_000_000,
  netFlow5dWon: 12_000_000_000,
};

const FUND_091160: EtfFundSummary = {
  ...FUND_444200,
  code: "091160",
  name: "KODEX 반도체",
  style: "passive",
  status: { source: "collected", holdingsAsOf: "2026-11-18", lastAttemptAt: null, refreshFailed: false },
  latestAumWon: 200_000_000_000,
};

const FUND_LIST: EtfFundList = { funds: [FUND_444200, FUND_091160] };

const DETAIL: EtfFundDetail = {
  fund: FUND_444200,
  holdings: [{ code: "000660", name: "SK하이닉스", weightBps: 2500, ma: { ma20: null, ma60: null, ma120: null } }],
  maAsOf: "2026-11-18",
};

const HISTORY: EtfHistory = {
  code: "444200",
  firstCollectedOn: "2026-11-12",
  pairs: [
    { before: "2026-11-14", after: "2026-11-18", commonScale: 0.94, added: 1, removed: 1, increased: 1, decreased: 1 },
    { before: "2026-11-12", after: "2026-11-14", commonScale: 1, added: 0, removed: 0, increased: 1, decreased: 0 },
  ],
};

const SINGLE_HISTORY: EtfHistory = {
  code: "091160",
  firstCollectedOn: "2026-11-18",
  pairs: [],
};

const LATEST_CHANGES: EtfChanges = {
  code: "444200",
  before: "2026-11-14",
  after: "2026-11-18",
  commonScale: 0.94,
  rows: [
    { code: "000660", name: "SK하이닉스", beforeQuantity: 1000, afterQuantity: 1200, realChange: 0.277, kind: "increased" },
    { code: "035420", name: "NAVER", beforeQuantity: 1000, afterQuantity: 940, realChange: 0, kind: "unchanged" },
    { code: "402340", name: "SK스퀘어", beforeQuantity: null, afterQuantity: 300, realChange: null, kind: "added" },
    { code: "086520", name: "에코프로", beforeQuantity: 100, afterQuantity: null, realChange: null, kind: "removed" },
  ],
};

const EARLIER_CHANGES: EtfChanges = {
  code: "444200",
  before: "2026-11-12",
  after: "2026-11-14",
  commonScale: 1,
  rows: [{ code: "051910", name: "LG화학", beforeQuantity: 100, afterQuantity: 110, realChange: 0.1, kind: "increased" }],
};

const FLOWS: EtfFlowRanking = {
  status: { state: "ready", configured: true, latestDate: "2026-11-18", firstDate: "2026-11-01", collectedDays: 20, backfillTargetDays: 20, lastAttemptAt: null, message: null },
  window: 5,
  direction: "inflow",
  scope: "all",
  sort: "amount",
  fromDate: "2026-11-12",
  toDate: "2026-11-18",
  summary: { totalEtfCount: 2, totalAumWon: 700_000_000_000, totalNetFlowWon: 25_000_000_000, inflowEtfCount: 1, outflowEtfCount: 1, inflowTotalWon: 30_000_000_000, outflowTotalWon: 5_000_000_000, topInflowCode: "444200", topInflowName: "KODEX AI반도체", topInflowWon: 12_000_000_000, topOutflowCode: null, topOutflowName: null, topOutflowWon: null },
  rows: [
    {
      code: "444200",
      name: "KODEX AI반도체",
      issuer: "삼성",
      inCatalog: true,
      style: "active",
      listedShares: 1_000_000,
      shareChange: 100_000,
      shareChangePct: 10,
      netFlowWon: 12_000_000_000,
      netFlow1dWon: 3_000_000_000,
      netFlow5dWon: 12_000_000_000,
      netFlow20dWon: 25_000_000_000,
      flowToAumPct: 2.4,
      aumWon: 500_000_000_000,
      marketCapWon: 500_000_000_000,
      nav: 10_000,
      closePrice: 10_050,
      premiumBps: 50,
      streakDays: 3,
      sparklineFlow: [1, 2, 3],
    },
  ],
};

const ACCUMULATION: EtfAccumulation = {
  window: 5,
  style: "active",
  direction: "buy",
  fromDate: "2026-11-14",
  toDate: "2026-11-18",
  collectedDays: 5,
  maAsOf: "2026-11-18",
  rows: [
    {
      code: "000660",
      name: "SK하이닉스",
      buyingEtfCount: 3,
      addedEtfCount: 1,
      increasedEtfCount: 2,
      sellingEtfCount: 0,
      removedEtfCount: 0,
      decreasedEtfCount: 0,
      medianRealChange: 12.5,
      ma: { ma20: null, ma60: null, ma120: null },
      contributors: [{ fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "increased", realChange: 12.5, beforeWeightBps: 2000, afterWeightBps: 2500 }],
    },
  ],
};

const SHARES_SERIES = (code: string, name: string): EtfSharesSeries => ({
  status: FLOWS.status,
  code,
  name,
  inCatalog: true,
  latest: {
    date: "2026-11-18",
    listedShares: 1_000_000,
    aumWon: 500_000_000_000,
    marketCapWon: 500_000_000_000,
    nav: 10_000,
    closePrice: 10_050,
    premiumBps: 50,
    netFlow1dWon: 3_000_000_000,
    netFlow5dWon: 12_000_000_000,
    netFlow20dWon: 25_000_000_000,
    shareChange5dPct: 10,
    shareChange20dPct: 20,
    streakDays: 3,
  },
  points: [
    {
      date: "2026-11-17",
      listedShares: 950_000,
      shareDelta: 50_000,
      nav: 9_900,
      closePrice: 9_950,
      aumWon: 470_000_000_000,
      marketCapWon: 470_000_000_000,
      netFlowWon: 2_000_000_000,
      cumNetFlowWon: 2_000_000_000,
      premiumBps: 50,
      tradingValueWon: 10_000_000_000,
      splitAdjusted: false,
    },
    {
      date: "2026-11-18",
      listedShares: 1_000_000,
      shareDelta: 50_000,
      nav: 10_000,
      closePrice: 10_050,
      aumWon: 500_000_000_000,
      marketCapWon: 500_000_000_000,
      netFlowWon: 3_000_000_000,
      cumNetFlowWon: 5_000_000_000,
      premiumBps: 50,
      tradingValueWon: 12_000_000_000,
      splitAdjusted: false,
    },
  ],
});

const ACCUMULATION_SELL_20: EtfAccumulation = {
  ...ACCUMULATION,
  window: 20,
  direction: "sell",
  rows: [
    {
      ...ACCUMULATION.rows[0]!,
      buyingEtfCount: 0,
      addedEtfCount: 0,
      increasedEtfCount: 0,
      sellingEtfCount: 2,
      removedEtfCount: 1,
      decreasedEtfCount: 1,
      contributors: [
        {
          fundCode: "444200",
          fundName: "KODEX AI반도체",
          style: "active",
          kind: "removed",
          realChange: null,
          beforeWeightBps: 2000,
          afterWeightBps: null,
        },
      ],
    },
  ],
};

beforeEach(() => {
  localStorage.clear();
  useSelectionStore.setState({ dialog: null, toasts: [], toast: null });
});

resetDomAfterEach();

function renderEtf(
  route = "/etf?code=444200&tab=history",
  overrides: { changesFailOnce?: boolean; accumulation?: EtfAccumulation } = {},
) {
  let failOnce = overrides.changesFailOnce ?? false;
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/etf/funds") return { body: FUND_LIST };
    if (pathname === "/api/etf/funds/444200") return { body: DETAIL };
    if (pathname === "/api/etf/funds/091160") return { body: { ...DETAIL, fund: FUND_091160 } };
    if (pathname === "/api/etf/funds/444200/history") return { body: HISTORY };
    if (pathname === "/api/etf/funds/091160/history") return { body: SINGLE_HISTORY };
    if (pathname === "/api/etf/funds/444200/changes") {
      if (failOnce) {
        failOnce = false;
        return { status: 503, body: { error: { code: "internal", message: "실패", reason: null, retryAt: null, manualActionRequired: false } } };
      }
      return { body: url.searchParams.get("before") === "2026-11-12" ? EARLIER_CHANGES : LATEST_CHANGES };
    }
    if (pathname === "/api/etf/flows") return { body: FLOWS };
    if (pathname === "/api/etf/accumulation") {
      if (overrides.accumulation !== undefined) {
        return { body: overrides.accumulation };
      }
      if (url.searchParams.get("direction") === "sell" && url.searchParams.get("window") === "20") {
        return { body: ACCUMULATION_SELL_20 };
      }
      return { body: ACCUMULATION };
    }
    if (pathname === "/api/etf/funds/444200/shares") return { body: SHARES_SERIES("444200", "KODEX AI반도체") };
    if (pathname === "/api/etf/funds/091160/shares") return { body: SHARES_SERIES("091160", "KODEX 반도체") };
    if (pathname === "/api/etf/stocks/000660") return { body: { code: "000660", name: "SK하이닉스", holders: [] } };
    return { body: {} };
  });

  return renderWithProviders(
    <Routes>
      <Route path="/etf" element={<EtfPage />} />
      <Route path="/" element={<div data-testid="home-chart" />} />
    </Routes>,
    { route },
  );
}

test("ETF 변경 이력 타임라인, 쌍 선택, CU 보정 토글, 단일 수집일 안내 및 오류 재시도", async () => {
  const { client } = renderEtf("/etf?code=444200&tab=history", { changesFailOnce: true });

  expect(await screen.findByText(/증감을 불러오지 못했습니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));

  const table = await screen.findByRole("table", { name: "종목별 증감 표" });
  expect(within(table).getByText("SK하이닉스")).toBeTruthy();
  expect(within(table).getByText("늘림").getAttribute("data-tone")).toBe("up");
  expect(table.textContent).toContain("+27.7%");
  expect(table.textContent).toContain("유지");

  fireEvent.click(screen.getByRole("switch", { name: "CU 배율 보정" }));
  expect(table.textContent).toContain("+20.0%");
  expect(table.textContent).toContain("CU 노이즈");

  const timeline = screen.getByRole("region", { name: "날짜 쌍 타임라인" });
  const earlierBtn = timeline.querySelector('[data-pair="2026-11-14"]')!;
  fireEvent.click(earlierBtn);
  expect(await screen.findByText("LG화학")).toBeTruthy();
  expect(within(screen.getByRole("table", { name: "종목별 증감 표" })).queryByText("SK하이닉스")).toBeNull();

  fireEvent.click(screen.getByRole("list", { name: "ETF" }).querySelector('[data-code="091160"]')!);
  expect(await screen.findByText(/첫 수집일 2026-11-18/)).toBeTruthy();
  client.clear();
});

test("자금 유입(flows) 및 ETF 매수 축적(accumulation) 탭 전환과 상세 펼치기가 동작한다", async () => {
  const { client } = renderEtf("/etf?code=444200&tab=flows");

  expect((await screen.findAllByText("KODEX AI반도체")).length).toBeGreaterThanOrEqual(1);
  expect((await screen.findByText("▲ 3일")).getAttribute("data-tone")).toBe("up");

  fireEvent.click(screen.getByRole("tab", { name: "동시 매집" }));
  const toggleBtn = await screen.findByRole("button", { name: "SK하이닉스 매집 ETF 펼치기" });
  fireEvent.click(toggleBtn);
  expect((await screen.findAllByText("KODEX AI반도체")).length).toBeGreaterThanOrEqual(1);
  expect(screen.getByText("늘림").getAttribute("data-tone")).toBe("up");
  client.clear();
});

test("목록 토글 버튼이 aria-pressed와 레일 표시를 전환한다", async () => {
  const { client } = renderEtf("/etf");

  const toggle = await screen.findByRole("button", { name: "목록" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("complementary", { name: "ETF 목록" })).toBeNull();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("complementary", { name: "ETF 목록" })).toBeTruthy();

  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("complementary", { name: "ETF 목록" })).toBeNull();
  client.clear();
});

test("동시 매집 드릴다운 뒤 돌아가기를 누르면 원래 조건이 복원된다", async () => {
  const { client } = renderEtf("/etf");

  await screen.findByRole("table", { name: "동시 매집 종목 표" });
  fireEvent.click(screen.getByRole("button", { name: "동시 매도" }));
  fireEvent.click(screen.getByRole("button", { name: "20일" }));

  const toggleBtn = await screen.findByRole("button", { name: "SK하이닉스 매도 ETF 펼치기" });
  fireEvent.click(toggleBtn);
  fireEvent.click(await screen.findByRole("button", { name: "KODEX AI반도체 구성 보기" }));

  const backBtn = await screen.findByRole("button", { name: "← 동시 매집으로 돌아가기" });
  fireEvent.click(backBtn);

  await screen.findByRole("table", { name: "동시 매도 종목 표" });
  expect(screen.getByRole("button", { name: "동시 매도" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "20일" }).getAttribute("aria-pressed")).toBe("true");
  client.clear();
});

test("좌수·자금 탭에서 ETF를 바꿔도 주소의 기간과 보조선 설정이 유지된다", async () => {
  const { client } = renderEtf("/etf?code=444200&tab=shares");

  await screen.findByRole("table", { name: "일별 상장좌수 원장 표" });
  fireEvent.click(screen.getByRole("button", { name: "20일" }));
  fireEvent.click(await screen.findByRole("button", { name: "순자산(AUM)" }));

  fireEvent.click(screen.getByRole("list", { name: "ETF" }).querySelector('[data-code="091160"]')!);
  expect(await screen.findByRole("heading", { name: "KODEX 반도체", level: 2 })).toBeTruthy();
  expect((await screen.findByRole("button", { name: "20일" })).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "순자산(AUM)" }).getAttribute("aria-pressed")).toBe("true");
  client.clear();
});

test("동시 매도 표에서 화살표·Home·End 키로 선택과 ETF 목록이 바뀌고 경계에서 닫히지 않는다", async () => {
  const multiSell: EtfAccumulation = {
    ...ACCUMULATION_SELL_20,
    window: 5,
    rows: [
      {
        code: "222800",
        name: "심텍",
        buyingEtfCount: 0,
        addedEtfCount: 0,
        increasedEtfCount: 0,
        sellingEtfCount: 7,
        removedEtfCount: 3,
        decreasedEtfCount: 4,
        medianRealChange: -0.184,
        ma: { ma20: "below", ma60: "below", ma120: "below" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "removed", realChange: null, beforeWeightBps: 410, afterWeightBps: null },
        ],
      },
      {
        code: "003230",
        name: "삼양식품",
        buyingEtfCount: 0,
        addedEtfCount: 0,
        increasedEtfCount: 0,
        sellingEtfCount: 5,
        removedEtfCount: 2,
        decreasedEtfCount: 3,
        medianRealChange: -0.121,
        ma: { ma20: "below", ma60: "above", ma120: "above" },
        contributors: [
          { fundCode: "091160", fundName: "KODEX 반도체", style: "passive", kind: "decreased", realChange: -0.121, beforeWeightBps: 300, afterWeightBps: 260 },
        ],
      },
      {
        code: "214450",
        name: "파마리서치",
        buyingEtfCount: 0,
        addedEtfCount: 0,
        increasedEtfCount: 0,
        sellingEtfCount: 4,
        removedEtfCount: 1,
        decreasedEtfCount: 3,
        medianRealChange: -0.097,
        ma: { ma20: "below", ma60: "below", ma120: "above" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "decreased", realChange: -0.097, beforeWeightBps: 220, afterWeightBps: 198 },
        ],
      },
    ],
  };
  const { client } = renderEtf("/etf?dir=sell", { accumulation: multiSell });

  const scroller = await screen.findByRole("region", { name: "동시 매도 순위 3종목" });
  scroller.focus();

  fireEvent.keyDown(scroller, { key: "ArrowDown" });
  expect(await screen.findByRole("region", { name: "심텍 매도 ETF 목록" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "심텍 매도 ETF 펼치기" }).tabIndex).toBe(0);
  expect(screen.getByRole("button", { name: "삼양식품 매도 ETF 펼치기" }).tabIndex).toBe(-1);

  fireEvent.keyDown(scroller, { key: "ArrowDown" });
  expect(await screen.findByRole("region", { name: "삼양식품 매도 ETF 목록" })).toBeTruthy();

  fireEvent.keyDown(scroller, { key: "End" });
  expect(await screen.findByRole("region", { name: "파마리서치 매도 ETF 목록" })).toBeTruthy();

  fireEvent.keyDown(scroller, { key: "ArrowDown" });
  expect(screen.getByRole("region", { name: "파마리서치 매도 ETF 목록" })).toBeTruthy();

  fireEvent.keyDown(scroller, { key: "Home" });
  expect(await screen.findByRole("region", { name: "심텍 매도 ETF 목록" })).toBeTruthy();

  fireEvent.keyDown(scroller, { key: "ArrowUp" });
  expect(screen.getByRole("region", { name: "심텍 매도 ETF 목록" })).toBeTruthy();
  client.clear();
});

test("40행 넘는 동시 매집 자료에서 모두 보기 버튼 없이 모든 행이 렌더된다", async () => {
  const rows = Array.from({ length: 45 }, (_, index) => ({
    ...ACCUMULATION.rows[0]!,
    code: String(100000 + index).padStart(6, "0"),
    name: `종목${index + 1}`,
    buyingEtfCount: 45 - index,
  }));
  const { client } = renderEtf("/etf", { accumulation: { ...ACCUMULATION, rows } });

  const table = await screen.findByRole("table", { name: "동시 매집 종목 표" });
  expect(table.querySelectorAll("tbody tr")).toHaveLength(45);
  expect(screen.queryByRole("button", { name: /모두 보기/ })).toBeNull();
  client.clear();
});

test("레이더 v2는 단일 탭 정지·화살표+Enter 선택·표시수/스케일/구간 줌·비중 급증 칩과 드릴다운 복원을 지킨다", async () => {
  const multiBuy: EtfAccumulation = {
    ...ACCUMULATION,
    rows: [
      {
        code: "000660",
        name: "SK하이닉스",
        buyingEtfCount: 5,
        addedEtfCount: 1,
        increasedEtfCount: 4,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.25,
        ma: { ma20: "above", ma60: "above", ma120: "above" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "increased", realChange: 0.25, beforeWeightBps: 2000, afterWeightBps: 2500 },
        ],
      },
      {
        code: "005930",
        name: "삼성전자",
        buyingEtfCount: 2,
        addedEtfCount: 0,
        increasedEtfCount: 2,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.08,
        ma: { ma20: "above", ma60: "below", ma120: "below" },
        contributors: [
          { fundCode: "091160", fundName: "KODEX 반도체", style: "passive", kind: "increased", realChange: 0.08, beforeWeightBps: 1200, afterWeightBps: 1300 },
        ],
      },
      {
        code: "402340",
        name: "SK스퀘어",
        buyingEtfCount: 1,
        addedEtfCount: 1,
        increasedEtfCount: 0,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: null,
        ma: { ma20: "above", ma60: "above", ma120: "below" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "added", realChange: null, beforeWeightBps: null, afterWeightBps: 180 },
        ],
      },
    ],
  };

  const { client } = renderEtf("/etf", { accumulation: multiBuy });
  const radarRegion = await screen.findByRole("region", { name: "컨빅션 버블 레이더" });
  const radarSvg = within(radarRegion).getByRole("group", { name: /^컨빅션 버블 레이더 / });
  expect(radarSvg.getAttribute("tabindex")).toBe("0");
  expect(radarSvg.querySelectorAll('[tabindex="0"]')).toHaveLength(0);

  fireEvent.keyDown(radarSvg, { key: "ArrowRight" });
  const live = within(radarRegion).getByTestId("etf-radar-live");
  expect(live.getAttribute("aria-live")).toBe("polite");
  expect(live.textContent).not.toBe("");
  fireEvent.keyDown(radarSvg, { key: "Enter" });
  const table = screen.getByRole("table", { name: "동시 매집 종목 표" });
  expect(table.querySelector('tr[data-code="000660"]')?.getAttribute("aria-expanded")).toBe("true");

  fireEvent.click(within(within(radarRegion).getByRole("group", { name: "구간 줌" })).getByRole("button", { name: "고확신" }));
  expect(screen.getByRole("heading", { name: "동시 매집 순위 · 1 / 3종목" })).toBeTruthy();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(1);

  fireEvent.click(within(radarRegion).getByRole("button", { name: "리셋" }));
  expect(screen.getByRole("heading", { name: "동시 매집 순위 · 3종목" })).toBeTruthy();
  expect(table.querySelectorAll("tbody tr")).toHaveLength(3);

  fireEvent.click(within(screen.getByRole("group", { name: "동시 매집 필터" })).getByRole("button", { name: "비중 급증 +15%↑" }));
  expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(table.querySelector('tr[data-code="000660"]')).toBeTruthy();
  client.clear();
});

test("레이더 주소 상태(n·sc·z·sel)로 열면 버튼이 눌려 있고 드릴다운 뒤 돌아가기로 복원된다", async () => {
  const multiBuy: EtfAccumulation = {
    ...ACCUMULATION,
    rows: [
      {
        code: "000660",
        name: "SK하이닉스",
        buyingEtfCount: 5,
        addedEtfCount: 1,
        increasedEtfCount: 4,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.25,
        ma: { ma20: "above", ma60: "above", ma120: "above" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "increased", realChange: 0.25, beforeWeightBps: 2000, afterWeightBps: 2500 },
        ],
      },
      {
        code: "005930",
        name: "삼성전자",
        buyingEtfCount: 2,
        addedEtfCount: 0,
        increasedEtfCount: 2,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.08,
        ma: { ma20: "above", ma60: "below", ma120: "below" },
        contributors: [
          { fundCode: "091160", fundName: "KODEX 반도체", style: "passive", kind: "increased", realChange: 0.08, beforeWeightBps: 1200, afterWeightBps: 1300 },
        ],
      },
    ],
  };

  const { client } = renderEtf("/etf?n=50&sc=lin&z=hi&sel=000660", { accumulation: multiBuy });
  const restoredRadar = await screen.findByRole("region", { name: "컨빅션 버블 레이더" });
  expect(within(within(restoredRadar).getByRole("group", { name: "표시 수" })).getByRole("button", { name: "Top 50" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(within(restoredRadar).getByRole("group", { name: "스케일" })).getByRole("button", { name: "선형" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(within(restoredRadar).getByRole("group", { name: "구간 줌" })).getByRole("button", { name: "고확신" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(await screen.findByRole("button", { name: "KODEX AI반도체 구성 보기" }));
  fireEvent.click(await screen.findByRole("button", { name: "← 동시 매집으로 돌아가기" }));
  const afterBack = await screen.findByRole("region", { name: "컨빅션 버블 레이더" });
  expect(within(within(afterBack).getByRole("group", { name: "표시 수" })).getByRole("button", { name: "Top 50" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(within(afterBack).getByRole("group", { name: "스케일" })).getByRole("button", { name: "선형" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(within(afterBack).getByRole("group", { name: "구간 줌" })).getByRole("button", { name: "고확신" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("table", { name: "동시 매집 종목 표" }).querySelector('tr[data-code="000660"]')?.getAttribute("aria-expanded")).toBe("true");
  client.clear();
});

test("인스펙터 4칸 통계·전→후 비중 막대·순위표 검색·행 호버↔버블 강조가 동작한다", async () => {
  const multiBuy: EtfAccumulation = {
    ...ACCUMULATION,
    rows: [
      {
        code: "000660",
        name: "SK하이닉스",
        buyingEtfCount: 4,
        addedEtfCount: 1,
        increasedEtfCount: 3,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.25,
        ma: { ma20: "above", ma60: "above", ma120: "above" },
        contributors: [
          { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "increased", realChange: 0.25, beforeWeightBps: 2000, afterWeightBps: 2500 },
          { fundCode: "091160", fundName: "KODEX 반도체", style: "passive", kind: "added", realChange: null, beforeWeightBps: null, afterWeightBps: 180 },
        ],
      },
      {
        code: "005930",
        name: "삼성전자",
        buyingEtfCount: 2,
        addedEtfCount: 0,
        increasedEtfCount: 2,
        sellingEtfCount: 0,
        removedEtfCount: 0,
        decreasedEtfCount: 0,
        medianRealChange: 0.08,
        ma: { ma20: "above", ma60: "below", ma120: "below" },
        contributors: [
          { fundCode: "091160", fundName: "KODEX 반도체", style: "passive", kind: "increased", realChange: 0.08, beforeWeightBps: 1200, afterWeightBps: 1300 },
        ],
      },
    ],
  };

  const { client } = renderEtf("/etf?sel=000660", { accumulation: multiBuy });
  const inspector = await screen.findByRole("region", { name: "SK하이닉스 매집 ETF 목록" });
  expect(inspector.textContent).toContain("+6.80%p");
  expect(inspector.textContent).toContain("20.00% → 25.00%");
  expect(inspector.textContent).toContain("- → 1.80%");
  expect(inspector.querySelector(".etf-acc-contrib-before")).toBeTruthy();

  const table = screen.getByRole("table", { name: "동시 매집 종목 표" });
  const samsungRow = table.querySelector('tr[data-code="005930"]')!;
  fireEvent.mouseEnter(samsungRow);
  const radarRegion = screen.getByRole("region", { name: "컨빅션 버블 레이더" });
  expect(radarRegion.querySelector('[data-bubble-code="005930"]')?.getAttribute("data-hovered")).toBe("true");

  const searchBox = screen.getByRole("searchbox", { name: "순위표 검색" });
  fireEvent.change(searchBox, { target: { value: "삼성" } });
  expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(table.querySelector('tr[data-code="005930"]')).toBeTruthy();
  expect(screen.getByRole("heading", { name: "동시 매집 순위 · 1 / 2종목" })).toBeTruthy();
  client.clear();
});

test("핵심 컨빅션 Top 5 카드 줄이 상위 5종목을 표시하고 선택·호버·필터와 연동된다", async () => {
  const rows = Array.from({ length: 7 }, (_, index) => ({
    code: String(300000 + index).padStart(6, "0"),
    name: `핵심종목${index + 1}`,
    buyingEtfCount: 10 - index,
    addedEtfCount: index === 0 ? 2 : 0,
    increasedEtfCount: 10 - index - (index === 0 ? 2 : 0),
    sellingEtfCount: 0,
    removedEtfCount: 0,
    decreasedEtfCount: 0,
    medianRealChange: 0.2 - index * 0.02,
    ma: { ma20: "above" as const, ma60: "above" as const, ma120: "above" as const },
    contributors: [
      { fundCode: "444200", fundName: "KODEX AI반도체", style: "active" as const, kind: index === 0 ? ("added" as const) : ("increased" as const), realChange: index === 0 ? null : 0.2, beforeWeightBps: index === 0 ? null : 100, afterWeightBps: 150 },
    ],
  }));

  const { client } = renderEtf("/etf", { accumulation: { ...ACCUMULATION, rows } });
  const strip = await screen.findByRole("group", { name: "핵심 컨빅션 Top 5" });
  const cards = within(strip).getAllByRole("button");
  expect(cards).toHaveLength(5);
  expect(cards[0]!.textContent).toContain("핵심종목1");
  expect(cards[4]!.textContent).toContain("핵심종목5");

  fireEvent.mouseEnter(cards[1]!);
  const radar = screen.getByRole("region", { name: "컨빅션 버블 레이더" });
  expect(radar.querySelector('[data-bubble-code="300001"]')?.getAttribute("data-hovered")).toBe("true");

  fireEvent.click(cards[1]!);
  expect(cards[1]!.getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByRole("region", { name: "핵심종목2 매집 ETF 목록" })).toBeTruthy();

  fireEvent.click(within(screen.getByRole("group", { name: "동시 매집 필터" })).getByRole("button", { name: "신규 편입 포함" }));
  expect(within(screen.getByRole("group", { name: "핵심 컨빅션 Top 5" })).getAllByRole("button")).toHaveLength(1);
  client.clear();
});
