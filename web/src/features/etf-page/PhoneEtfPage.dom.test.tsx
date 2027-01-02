// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { EtfChanges } from "../../api/generated/EtfChanges";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfFundList } from "../../api/generated/EtfFundList";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import type { EtfHistory } from "../../api/generated/EtfHistory";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { PhoneEtfPage } from "./PhoneEtfPage";

const FUND_444200: EtfFundSummary = {
  code: "444200",
  name: "KODEX AI반도체",
  issuer: "삼성",
  style: "active",
  picksStocks: true,
  benchmark: "AI반도체",
  holdingsCount: 4,
  top5WeightBps: 8500,
  effectiveHoldings: 3.5,
  status: { source: "collected", holdingsAsOf: "2026-11-18", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
  recentActivity: null,
  latestAumWon: 500_000_000_000,
  netFlow5dWon: 12_000_000_000,
};

const FUND_091160: EtfFundSummary = {
  ...FUND_444200,
  code: "091160",
  name: "KODEX 반도체",
  style: "passive",
  status: { source: "collected", holdingsAsOf: "2026-11-18", lastAttemptAt: null, refreshFailed: false, holdingsUpdatedAt: null },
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

resetDomAfterEach();

function renderPhoneEtf(route: string, { changesFailOnce = false }: { changesFailOnce?: boolean } = {}) {
  let failOnce = changesFailOnce;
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
    return undefined;
  });
  return renderWithProviders(<PhoneEtfPage />, { route });
}

test("바뀐 종목은 실패하면 다시 받고, CU 배율 보정과 날짜 선택에 따라 목록이 바뀐다", async () => {
  const { client } = renderPhoneEtf("/etf?code=444200&tab=history", { changesFailOnce: true });

  expect(await screen.findByText(/증감을 불러오지 못했습니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));

  const list = await screen.findByRole("table", { name: "종목별 증감 목록" });
  expect(within(list).getByRole("button", { name: "SK하이닉스 담은 ETF 보기" }).closest("tr")!.textContent).toContain("+27.7%");
  expect(within(list).queryByText("CU 노이즈")).toBeNull();

  fireEvent.click(screen.getByRole("switch", { name: /CU 배율 보정/ }));
  const raw = screen.getByRole("table", { name: "종목별 증감 목록" });
  expect(within(raw).getByRole("button", { name: "SK하이닉스 담은 ETF 보기" }).closest("tr")!.textContent).toContain("+20.0%");
  expect(within(raw).getByText("CU 노이즈")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "2026-11-12부터 2026-11-14까지" }));
  expect(await screen.findByText("LG화학")).toBeTruthy();
  expect(screen.queryByText("SK하이닉스")).toBeNull();
  client.clear();
});

test("수집일이 하루뿐인 ETF는 첫 수집일을 알린다", async () => {
  const { client } = renderPhoneEtf("/etf?code=091160&tab=history");
  expect(await screen.findByText(/자료 시작일 2026-11-18/)).toBeTruthy();
  client.clear();
});
