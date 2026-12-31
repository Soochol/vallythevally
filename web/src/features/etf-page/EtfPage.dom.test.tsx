// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { EtfAccumulation } from "../../api/generated/EtfAccumulation";
import type { EtfFlowRanking } from "../../api/generated/EtfFlowRanking";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import type { EtfLeverage } from "../../api/generated/EtfLeverage";
import type { EtfRiver } from "../../api/generated/EtfRiver";
import type { EtfSharesSeries } from "../../api/generated/EtfSharesSeries";
import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import type { EtfStockOwnership } from "../../api/generated/EtfStockOwnership";
import { errorResponse, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { EtfPage } from "./EtfPage";

const NO_MA = { ma20: null, ma60: null, ma120: null };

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

const FUNDS = [FUND_444200, FUND_091160];

const detailOf = (fund: EtfFundSummary): EtfFundDetail => ({
  fund,
  holdings: [
    { code: "000660", name: "SK하이닉스", weightBps: 6000, ma: NO_MA },
    { code: "005930", name: "삼성전자", weightBps: 4000, ma: NO_MA },
  ],
  maAsOf: null,
});

const accumulationOf = (window: 5 | 20, direction: "buy" | "sell", collectedDays = 6): EtfAccumulation => ({
  window,
  style: "active",
  direction,
  fromDate: "2026-11-14",
  toDate: "2026-11-18",
  collectedDays,
  comparedDays: [],
  maAsOf: null,
  rows: [
    {
      code: direction === "buy" ? "000660" : "005930",
      name: direction === "buy" ? "SK하이닉스" : "삼성전자",
      buyingEtfCount: 0,
      addedEtfCount: 0,
      increasedEtfCount: 0,
      sellingEtfCount: 0,
      removedEtfCount: 0,
      decreasedEtfCount: 0,
      medianRealChange: null,
      ma: NO_MA,
      contributors: [
        direction === "buy"
          ? { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "increased", realChange: 0.2, beforeWeightBps: 5000, afterWeightBps: 6000 }
          : { fundCode: "444200", fundName: "KODEX AI반도체", style: "active", kind: "decreased", realChange: -0.2, beforeWeightBps: 5000, afterWeightBps: 4000 },
      ],
    },
  ],
});

const STATUS: EtfFlowRanking["status"] = { state: "ready", configured: true, latestDate: "2026-11-13", firstDate: "2026-11-01", collectedDays: 20, backfillTargetDays: 20, lastAttemptAt: null, message: null };

const flowsOf = (direction: EtfFlowRanking["direction"]): EtfFlowRanking => ({
  status: STATUS,
  window: 5,
  direction,
  scope: "all",
  sort: "amount",
  fromDate: "2026-11-09",
  toDate: "2026-11-13",
  dailyDates: [],
  summary: { totalEtfCount: 2, totalAumWon: 0, totalNetFlowWon: 0, inflowEtfCount: 0, outflowEtfCount: 0, inflowTotalWon: 0, outflowTotalWon: 0, topInflowCode: null, topInflowName: null, topInflowWon: null, topOutflowCode: null, topOutflowName: null, topOutflowWon: null },
  rows: [],
});

const SHARES_ONLY: EtfSharesSeries = {
  status: STATUS,
  code: "069500",
  name: "KODEX 200",
  inCatalog: false,
  latest: { date: "2026-11-13", listedShares: 1, aumWon: 0, marketCapWon: 3_488_000_000_000, nav: 0, closePrice: 0, premiumBps: 0, netFlow1dWon: 0, netFlow5dWon: -32_000_000_000, netFlow20dWon: 0, shareChange5dPct: 0, shareChange20dPct: 0, streakDays: 0 },
  points: [{ date: "2026-11-13", listedShares: 1, shareDelta: 0, netFlowWon: -32_000_000_000, cumNetFlowWon: 0, aumWon: 0, marketCapWon: 0, nav: 0, closePrice: 0, premiumBps: 0, tradingValueWon: 0, splitAdjusted: false }],
};

const HOLDERS: EtfStockHolders = { code: "000660", name: "SK하이닉스", ma: NO_MA, maAsOf: null, flow5dWon: null, holders: [{ fund: FUND_444200, weightBps: 6000 }] };

const NO_MARKET: Readonly<Record<string, unknown>> = {
  "/api/etf/leverage": { rows: [] } satisfies EtfLeverage,
  "/api/bars": { bars: [], current: null },
};

resetDomAfterEach();

interface EtfServer {
  readonly collectedDays?: number;
  readonly server?: { sellFails: boolean; listReady?: boolean };
  readonly funds?: readonly EtfFundSummary[];
  readonly flowStatus?: EtfFlowRanking["status"];
  readonly sharesFail?: boolean;
  readonly shares?: EtfSharesSeries;
}

function renderEtf(route: string, { collectedDays = 6, server = { sellFails: false }, funds = FUNDS, flowStatus = STATUS, sharesFail = false, shares = SHARES_ONLY }: EtfServer = {}) {
  const fetched = stubFetch(({ pathname, url }) => {
    const direction = url.searchParams.get("direction");
    if (sharesFail && pathname.endsWith("/shares")) return errorResponse("실패", { code: "internal", status: 503 });
    if (pathname === "/api/etf/funds") return { body: { funds } };
    if (pathname === "/api/etf/flows") return { body: { ...flowsOf(direction as EtfFlowRanking["direction"]), status: flowStatus } };
    if (pathname === "/api/etf/accumulation") {
      if (direction === "sell" && server.sellFails) return errorResponse("실패", { code: "internal", status: 503 });
      return { body: accumulationOf(url.searchParams.get("window") === "20" ? 20 : 5, direction === "sell" ? "sell" : "buy", collectedDays) };
    }
    if (pathname === "/api/etf/river") return { body: { status: flowStatus, listReady: server.listReady !== false, dates: server.listReady === false ? [] : ["2026-11-13"], funds: [], stocks: [] } satisfies EtfRiver };
    if (pathname.endsWith("/ownership")) return { body: { code: "000660", ownership: { since: "2026-10-16", asOf: "2026-11-13", heldPct: 4.1, changePoints: 0.3, cause: "managers" } } satisfies EtfStockOwnership };
    const nothing = NO_MARKET[pathname];
    if (nothing !== undefined) return { body: nothing };
    if (pathname === "/api/quotes") return { body: [] };
    if (pathname === "/api/symbol-logos") return { body: [] };
    if (pathname === "/api/etf/funds/069500/shares") return { body: shares };
    if (pathname === "/api/etf/stocks/000660") return { body: HOLDERS };
    const fund = funds.find((entry) => pathname === `/api/etf/funds/${entry.code}`);
    if (fund !== undefined) return { body: detailOf(fund) };
    if (pathname.endsWith("/similar")) return { body: { code: "", items: [] } };
    return errorResponse("없음", { code: "not_found", status: 404 });
  });
  return { ...renderWithProviders(<EtfPage />, { route }), fetched };
}

test("산 자료와 판 자료 가운데 하나라도 못 받으면 알리고 다시 시도하면 채운다", async () => {
  const server = { sellFails: true };
  const { client } = renderEtf("/etf", { server });
  const wall = await screen.findByRole("region", { name: "담은 종목과 덜어낸 종목" });
  expect(await within(wall).findByText("ETF 구성 변화를 받지 못했습니다")).toBeTruthy();
  server.sellFails = false;
  fireEvent.click(within(wall).getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByText("액티브 ETF 1개가 SK하이닉스를 담고, 1개가 삼성전자를 덜어냈습니다")).toBeTruthy();
  client.clear();
});

test("구성을 하루만 모았으면 비교를 기다린다고 알린다", async () => {
  const { client } = renderEtf("/etf", { collectedDays: 1 });
  expect(await screen.findByText("구성을 비교할 이틀치 자료를 기다리는 중입니다")).toBeTruthy();
  client.clear();
});

test("고른 종목 판은 담은 ETF의 전후 비중과 지금 비중을 보인다", async () => {
  const { client } = renderEtf("/etf");
  const panel = await screen.findByRole("group", { name: "SK하이닉스 자세히" });
  await waitFor(() =>
    expect(within(panel).getAllByRole("button", { name: /KODEX AI반도체/ }).map((row) => row.textContent)).toEqual(["KODEX AI반도체50 → 60%", "KODEX AI반도체60%"]),
  );
  client.clear();
});

test("고른 종목 판은 ETF 전체가 쥔 몫과 바뀐 까닭을 문장으로 말한다", async () => {
  const { client } = renderEtf("/etf");
  expect(await screen.findByText(/ETF 전체가 쥔 몫은 4\.1%이고, 10월 16일보다 0\.3%p 늘었습니다\. 가장 큰 원인은 운용역이 더 담은 것입니다\./)).toBeTruthy();
  client.clear();
});

test("패시브 ETF의 바뀐 종목은 모든 ETF의 구성 변화에서 찾는다", async () => {
  const { client, fetched } = renderEtf("/etf?code=091160");
  expect(await screen.findByRole("heading", { name: "KODEX 반도체" })).toBeTruthy();
  await waitFor(() => expect(fetched.callsTo("GET", "/api/etf/accumulation").some((call) => call.url.searchParams.get("style") === "all")).toBe(true));
  expect(await screen.findByText(/최근 5일 동안 비중을 바꾼 종목은 없습니다/)).toBeTruthy();
  client.clear();
});

test("구성 자료가 없는 ETF는 이름과 자금만 보인다", async () => {
  const { client } = renderEtf("/etf?code=069500");
  expect(await screen.findByRole("heading", { name: "KODEX 200" })).toBeTruthy();
  expect(screen.getByText("5일 동안 320억원이 나갔습니다")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "구성 종목" })).toBeNull();
  client.clear();
});

test("모르는 코드에서 ETF 전체 보기를 누르면 ETF 전체가 열린다", async () => {
  const { client } = renderEtf("/etf?code=999999");
  expect(await screen.findByText("찾을 수 없는 ETF입니다")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "ETF 전체 보기" }));
  expect(await screen.findByRole("region", { name: "ETF 찾기" })).toBeTruthy();
  client.clear();
});

test("구성 변화를 못 받으면 종목 판, ETF 찾기, 구성 표 모두 바꾼 것이 없다고 말하지 않는다", async () => {
  const { client } = renderEtf("/etf?sel=000660", { server: { sellFails: true } });
  const panel = await screen.findByRole("group", { name: "SK하이닉스 자세히" });
  expect(await within(panel).findByText("바꾼 ETF를 받지 못했습니다.")).toBeTruthy();
  expect(panel.textContent).not.toContain("ETF가 없습니다");
  const finder = screen.getByRole("region", { name: "ETF 찾기" });
  expect(finder.textContent).not.toContain("바꾼 종목 없음");
  expect(within(finder).getByRole("button", { name: "다시 시도" })).toBeTruthy();
  fireEvent.click(within(finder).getByRole("button", { name: /KODEX AI반도체/ }));
  fireEvent.click(await screen.findByRole("button", { name: "표로 보기" }));
  expect(within(screen.getByRole("dialog")).queryByText("바꾸지 않음")).toBeNull();
  client.clear();
});

test("비교한 날이 고른 기간보다 짧으면 실제로 비교한 날수를 말한다", async () => {
  const { client } = renderEtf("/etf?win=20", { collectedDays: 6 });
  expect(await screen.findByText(/최근 5일 동안 액티브 ETF 1개가 담고 0개가 덜어냈습니다/)).toBeTruthy();
  client.clear();
});

test("자금 자료를 모으지 않으면 들고 난 돈이 없다고 말하지 않는다", async () => {
  const { client } = renderEtf("/etf", { flowStatus: { ...STATUS, state: "not_configured", configured: false, collectedDays: 0 } });
  expect(await screen.findByText("자금 자료를 아직 모으지 않습니다")).toBeTruthy();
  expect(screen.queryByText("이 기간에 들고 난 돈이 없습니다")).toBeNull();
  client.clear();
});

test("ETF 목록이 덜 들어왔으면 기다린다고 알리고, 들어오면 저절로 자금과 다른 ETF 자료를 다시 받는다", async () => {
  const server = { sellFails: false, listReady: false };
  const { client, fetched } = renderEtf("/etf", { server });
  expect(await screen.findByText("ETF 목록을 불러오는 중입니다")).toBeTruthy();
  expect(screen.queryByText("이 기간에 들고 난 돈이 없습니다")).toBeNull();
  const fundCalls = () => fetched.callsTo("GET", "/api/etf/funds").length;
  const before = fundCalls();
  server.listReady = true;
  await client.refetchQueries({ queryKey: ["etf", "river"] });
  expect(await screen.findByText("이 기간에 들고 난 돈이 없습니다")).toBeTruthy();
  await waitFor(() => expect(fundCalls()).toBeGreaterThan(before));
  client.clear();
});

test("ETF 하나의 자금을 못 받으면 알리고 다시 시도할 수 있다", async () => {
  const { client } = renderEtf("/etf?code=444200", { sharesFail: true });
  expect(await screen.findByText("들고 난 돈을 받지 못했습니다")).toBeTruthy();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
  expect(screen.getAllByText("받지 못함")).toHaveLength(4);
  client.clear();
});

test("목록에 없는 ETF의 자금을 못 받으면 없는 ETF라고 말하지 않는다", async () => {
  const { client } = renderEtf("/etf?code=069500", { sharesFail: true });
  expect(await screen.findByText("ETF 자료를 받지 못했습니다")).toBeTruthy();
  expect(screen.queryByText("찾을 수 없는 ETF입니다")).toBeNull();
  client.clear();
});

test("자금 자료가 하루치면 두 화면 모두 0원이나 없음 대신 기다린다고 말한다", async () => {
  const oneDay = { ...STATUS, collectedDays: 1 };
  const overview = renderEtf("/etf", { flowStatus: oneDay });
  expect(await screen.findByText("자금을 셈할 이틀치 자료를 기다리는 중입니다")).toBeTruthy();
  overview.unmount();
  overview.client.clear();

  const oneDayShares: EtfSharesSeries = { ...SHARES_ONLY, status: oneDay, latest: { ...SHARES_ONLY.latest!, netFlow5dWon: null }, points: SHARES_ONLY.points.map((point) => ({ ...point, netFlowWon: 0 })) };
  const { client } = renderEtf("/etf?code=069500", { shares: oneDayShares });
  expect(await screen.findByText("자금을 셈할 이틀치 자료를 기다리는 중입니다")).toBeTruthy();
  expect(screen.queryByText(/들고 난 돈이 없습니다/)).toBeNull();
  client.clear();
});
