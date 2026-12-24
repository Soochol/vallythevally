import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { IP_REJECTED, type ApiAnswer, type ApiRequest, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { CHART_SETTINGS, CODE, OTHER, registeredSymbols, seedVaultKeys, showDirectMeta, test } from "./fixtures/direct-app";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { cell, DEFAULT_LAYOUT_ID, expect, pickChartPeriod, SEARCH_BUTTON_TITLE, type Scenario } from "./harness";
import { openAdd } from "./indicator-ui";
import { addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109100500" });

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });

function orderBookJson(askPrice: number, bidPrice: number, totAsk: number, totBid: number): string {
  const map: Record<string, string | number> = {
    return_code: 0,
    return_msg: "",
    bid_req_base_tm: "100455",
    tot_sel_req: String(totAsk),
    tot_buy_req: String(totBid),
    ovt_sel_req: "0",
    ovt_buy_req: "0",
    exp_cntr_pric: String(bidPrice),
    exp_cntr_qty: "10",
    sel_fpr_bid: `+${askPrice}`,
    sel_fpr_req: "500",
    buy_fpr_bid: `+${bidPrice}`,
    buy_fpr_req: "600",
  };
  for (let rank = 2; rank <= 10; rank += 1) {
    map[`sel_${rank}th_pre_bid`] = `+${askPrice + (rank - 1) * 100}`;
    map[`sel_${rank}th_pre_req`] = "100";
    map[`buy_${rank}th_pre_bid`] = `+${bidPrice - (rank - 1) * 100}`;
    map[`buy_${rank}th_pre_req`] = "100";
  }
  return JSON.stringify(map);
}

function investorRow(dt: string) {
  return {
    dt,
    cur_prc: "201500",
    flu_rt: "150",
    acc_trde_qty: "50000",
    acc_trde_prica: "10075",
    ind_invsr: "-5555",
    frgnr_invsr: "+4321",
    orgn: "+1234",
    fnnc_invt: "+500",
    insrnc: "0",
    invtrt: "+200",
    etc_fnnc: "0",
    bank: "0",
    penfnd_etc: "+534",
    samo_fund: "0",
    natn: "0",
    etc_corp: "0",
    natfor: "0",
  };
}

function makeSyntheticMarketAnswer(request: ApiRequest): ApiAnswer | undefined {
  switch (request.apiId) {
    case "ka10080":
      if (request.continueKey === "MIN-P2") {
        return {
          body: JSON.stringify({
            return_code: 0,
            return_msg: "",
            stk_min_pole_chart_qry: [
              { cntr_tm: "20261109100200", open_pric: "+200700", high_pric: "+201000", low_pric: "+200600", cur_prc: "+200900", trde_qty: "120" },
              { cntr_tm: "20261109100100", open_pric: "+200500", high_pric: "+200800", low_pric: "+200400", cur_prc: "+200600", trde_qty: "110" },
            ],
          }),
        };
      }
      return {
        continueKey: "MIN-P2",
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_min_pole_chart_qry: [
            { cntr_tm: "20261109100400", open_pric: "+201100", high_pric: "+201600", low_pric: "+201000", cur_prc: "+201500", trde_qty: "300" },
            { cntr_tm: "20261109100300", open_pric: "+200900", high_pric: "+201300", low_pric: "+200800", cur_prc: "+201200", trde_qty: "200" },
          ],
        }),
      };
    case "ka10081":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_dt_pole_chart_qry: [
            { dt: "20261106", open_pric: "+201000", high_pric: "+202500", low_pric: "+200500", cur_prc: "+202000", trde_qty: "12000" },
            { dt: "20261105", open_pric: "+200000", high_pric: "+201500", low_pric: "+199500", cur_prc: "+201000", trde_qty: "11000" },
            { dt: "20261104", open_pric: "+199000", high_pric: "+200500", low_pric: "+198500", cur_prc: "+200000", trde_qty: "10000" },
          ],
        }),
      };
    case "ka10082":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_stk_pole_chart_qry: [
            { dt: "20261102", open_pric: "+200000", high_pric: "+203500", low_pric: "+199000", cur_prc: "+203000", trde_qty: "50000" },
          ],
        }),
      };
    case "ka10083":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_mth_pole_chart_qry: [
            { dt: "20261001", open_pric: "+195000", high_pric: "+205000", low_pric: "+194000", cur_prc: "+204000", trde_qty: "250000" },
          ],
        }),
      };
    case "ka10003":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          cntr_infr: [
            { tm: "100455", cur_prc: "+201500", cntr_trde_qty: "+15", cntr_str: "118.40", stex_tp: "KRX" },
            { tm: "100450", cur_prc: "+201400", cntr_trde_qty: "-7", cntr_str: "117.10", stex_tp: "KRX" },
          ],
        }),
      };
    case "ka10004":
      return { body: orderBookJson(201_600, 201_500, 8_888, 9_999) };
    case "ka10095":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          atn_stk_infr: [
            {
              stk_cd: "000660_AL",
              cur_prc: "+201500",
              base_pric: "198000",
              open_pric: "+199000",
              high_pric: "+202000",
              low_pric: "+198500",
              trde_qty: "456789",
              trde_prica: "92000",
              dt: "20261109",
              cntr_tm: "100455",
            },
          ],
        }),
      };
    case "ka10001":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_cd: "000660_AL",
          stk_nm: "SK하이닉스",
          mac: "1450000",
          flo_stk: "728002",
          per: "12.30",
          pbr: "1.80",
          roe: "15.20",
          eps: "16380",
          bps: "111900",
          for_exh_rt: "54.20",
          crd_rt: "0.22",
          "250hgst": "248500",
          "250lwst": "144700",
          upl_pric: "257000",
          lst_pric: "138600",
        }),
      };
    case "ka90008":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_tm_prm_trde_trnsn: [
            { tm: "100400", cur_prc: "+201500", prm_sell_qty: "223", prm_buy_qty: "1000", prm_netprps_qty: "+777", prm_sell_amt: "44", prm_buy_amt: "200", prm_netprps_amt: "+156" },
          ],
        }),
      };
    case "ka10059":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_invsr_orgn: [investorRow("20261109"), investorRow("20261106"), investorRow("20261105"), investorRow("20261104")],
        }),
      };
    case "ka10008":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          stk_frgnr: [
            { dt: "20261109", poss_stkcnt: "3950000", wght: "54.25" },
            { dt: "20261106", poss_stkcnt: "3940000", wght: "54.10" },
          ],
        }),
      };
    case "ka90001":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          thema_grp: [
            { thema_grp_cd: "101", thema_nm: "직결반도체", stk_num: "18", flu_rt: "+4.25", rising_stk_num: "15", fall_stk_num: "3", dt_prft_rt: "+7.50", main_stk: "SK하이닉스" },
          ],
        }),
      };
    case "ka90002":
      return {
        body: JSON.stringify({
          return_code: 0,
          return_msg: "",
          flu_rt: "+4.25",
          dt_prft_rt: "+7.50",
          thema_comp_stk: [
            { stk_cd: "000660_AL", stk_nm: "SK하이닉스", cur_prc: "201,500", flu_sig: "2", flu_rt: "+3.20", acc_trde_qty: "50,000", dt_prft_rt_n: "+6.40" },
          ],
        }),
      };
    default:
      return undefined;
  }
}

function setupLinkedChartLayout(scenario: Scenario, period: "1m" | "D"): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: CODE, venue: "combined", period, chartSettings: CHART_SETTINGS },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
}

async function bootDirectReady(page: Page, kiwoom: SyntheticKiwoom, owners: { of(path: "claim" | "beat" | "release"): unknown[] }): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => owners.of("claim").length).toBeGreaterThanOrEqual(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
}

async function switchSymbol(page: Page, code: string): Promise<void> {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  const option = dialog.getByRole("option").filter({ hasText: code }).first();
  await expect(option).toHaveAttribute("aria-disabled", "false");
  await option.click();
  await expect(dialog).toBeHidden();
}

async function runDirectMarketQuery(page: Page, id: number, query: Record<string, unknown>): Promise<unknown> {
  return page.evaluate(
    ({ requestId, marketQuery }) =>
      new Promise((resolve, reject) => {
        const port = (window as unknown as { __e2eEnginePort?: MessagePort }).__e2eEnginePort;
        if (!port) return reject(new Error("enginePort not attached"));
        const onMessage = (event: MessageEvent) => {
          const data = event.data as { type?: string; id?: number; outcome?: unknown } | null;
          if (data?.type === "market_query_result" && data.id === requestId) {
            port.removeEventListener("message", onMessage);
            resolve(data.outcome);
          }
        };
        port.addEventListener("message", onMessage);
        port.postMessage({ type: "market_query", id: requestId, query: marketQuery });
      }),
    { requestId: id, marketQuery: query },
  );
}

test("당일 시세 REST 6종은 직결 준비 후 프론트도어 호출 0건으로 합성 키움 값을 그린다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = makeSyntheticMarketAnswer;
  setupLinkedChartLayout(scenario, "1m");
  await bootDirectReady(page, kiwoom, owners);

  const frontDoor: string[] = [];
  const watched = new Set([
    "/api/bars",
    `/api/symbols/${OTHER}/trades`,
    `/api/symbols/${OTHER}/order-book`,
    `/api/symbols/${OTHER}/day-summary`,
    `/api/symbols/${OTHER}/fundamentals`,
    `/api/symbols/${OTHER}/program-trades`,
  ]);
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (watched.has(pathname)) frontDoor.push(pathname);
  });

  await switchSymbol(page, OTHER);
  const chart = cell(page).locator("[data-bar-count]");
  await expect(chart).toHaveAttribute("data-last-close", "201500");

  await addWindow(page, /^10호가/);
  await expect(page.getByTestId("book-total-ask")).toHaveText("8,888");
  await expect(page.getByTestId("book-window")).toContainText("201,500");

  await addWindow(page, /^체결$/);
  await expect(page.getByTestId("trades-window")).toContainText("201,500");

  await addWindow(page, /^프로그램 체결/);
  await expect(page.getByTestId("program-net-qty")).toHaveText("+777");

  const directApis = new Set(kiwoom.apiRequests.map((item) => item.apiId));
  for (const apiId of ["ka10080", "ka10003", "ka10004", "ka10095", "ka10001", "ka90008"]) {
    expect(directApis.has(apiId), apiId).toBe(true);
  }
  expect(frontDoor).toEqual([]);
});

const PROGRAM_PAGES = 6;

function programPageAnswer(continueKey: string | undefined): ApiAnswer {
  const index = continueKey === undefined ? 0 : Number(continueKey.replace("PRG-", ""));
  const net = String(1000 - index * 100);
  return {
    ...(index + 1 < PROGRAM_PAGES ? { continueKey: `PRG-${index + 1}` } : {}),
    body: JSON.stringify({
      return_code: 0,
      return_msg: "",
      stk_tm_prm_trde_trnsn: [
        { tm: `100${4 - Math.floor(index / 2)}${index % 2 === 0 ? "30" : "00"}`, cur_prc: "+201500", prm_sell_qty: "0", prm_buy_qty: net, prm_netprps_qty: `+${net}`, prm_sell_amt: "0", prm_buy_amt: net, prm_netprps_amt: `+${net}` },
      ],
    }),
  };
}

test("프로그램 체결창은 직결에서도 커서로 이전 줄을 끝까지 이어 받는다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request) => (request.apiId === "ka90008" ? programPageAnswer(request.continueKey) : makeSyntheticMarketAnswer(request));
  setupLinkedChartLayout(scenario, "1m");
  await bootDirectReady(page, kiwoom, owners);

  const frontDoor: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/symbols/${OTHER}/program-trades`) frontDoor.push(pathname);
  });
  await switchSymbol(page, OTHER);
  await addWindow(page, /^프로그램 체결/);

  await expect(page.getByTestId("program-window").getByText("10:02:00")).toBeVisible();
  const continued = kiwoom.apiRequests.filter((request) => request.apiId === "ka90008").map((request) => request.continueKey);
  expect(continued).toEqual([undefined, "PRG-1", "PRG-2", "PRG-3", "PRG-4", "PRG-5"]);
  expect(frontDoor).toEqual([]);
});

test("과거 분봉·일주월봉·투자자·외국인·키움 테마는 직결로 키움 TR을 호출하고 프론트도어 호출은 0건이다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = makeSyntheticMarketAnswer;
  setupLinkedChartLayout(scenario, "D");
  await bootDirectReady(page, kiwoom, owners);

  const frontDoor: string[] = [];
  const watched = new Set([
    "/api/bars",
    `/api/symbols/${OTHER}/investor-days`,
    `/api/symbols/${OTHER}/investor-net-shares`,
    `/api/symbols/${OTHER}/foreign-holdings`,
    "/api/kiwoom-themes",
    "/api/kiwoom-themes/101",
  ]);
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (watched.has(pathname)) frontDoor.push(pathname);
  });

  await switchSymbol(page, OTHER);
  const chart = cell(page).locator("[data-bar-count]");
  await expect(chart).toHaveAttribute("data-last-close", "202000");

  await pickChartPeriod(page, "주");
  await expect(chart).toHaveAttribute("data-last-close", "203000");

  await pickChartPeriod(page, "월");
  await expect(chart).toHaveAttribute("data-last-close", "204000");

  await pickChartPeriod(page, "일");
  await expect(chart).toHaveAttribute("data-last-close", "202000");

  const dialog = await openAdd(page);
  await dialog.getByRole("option", { name: "외국인 순매수", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "외국인 순매수" })).toBeVisible();
  await expect.poll(() => kiwoom.apiRequests.some((r) => r.apiId === "ka10059" && r.body.amt_qty_tp === "2")).toBe(true);

  await addWindow(page, /^일별 투자자/);
  const investorsWin = page.getByTestId("investors-window");
  await expect(investorsWin.getByTestId("investors-table")).toBeVisible();
  await expect.poll(() => kiwoom.apiRequests.some((r) => r.apiId === "ka10059" && r.body.amt_qty_tp === "1")).toBe(true);

  await addWindow(page, /^테마 리더보드/);
  const themesWin = page.getByTestId("themes-window");
  const themeRow = themesWin.getByTestId("theme-row-101");
  await expect(themeRow).toContainText("직결반도체");
  await themeRow.click();
  await expect(themesWin.getByTestId("theme-member-000660")).toBeVisible();

  const pastMinuteOutcome = (await runDirectMarketQuery(page, 900_001, {
    type: "bars",
    symbol: OTHER,
    venue: "combined",
    period: "1m",
    before: Date.parse("2026-11-09T10:03:00+09:00") / 1000,
    limit: 2,
  })) as { status: string; json?: string };
  expect(pastMinuteOutcome.status).toBe("ok");
  expect(JSON.parse(pastMinuteOutcome.json!).bars).toHaveLength(2);

  const foreignOutcome = (await runDirectMarketQuery(page, 900_002, {
    type: "foreign_holdings",
    symbol: OTHER,
    from: "2026-11-06",
    to: "2026-11-09",
  })) as { status: string; json?: string };
  expect(foreignOutcome.status).toBe("ok");
  expect(JSON.parse(foreignOutcome.json!).days).toHaveLength(2);

  const directApis = new Set(kiwoom.apiRequests.map((item) => item.apiId));
  for (const apiId of ["ka10080", "ka10081", "ka10082", "ka10083", "ka10059", "ka10008", "ka90001", "ka90002"]) {
    expect(directApis.has(apiId), apiId).toBe(true);
  }
  expect(frontDoor).toEqual([]);
});

test("직결 키움 오류(502·연결 끊김·8050)가 나면 프론트도어로 폴백해 빈 화면 없이 채운다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = (request) => {
    if (request.apiId === "ka10081") return { status: 502, body: "{}" };
    if (request.apiId === "ka90001") return "reset";
    if (request.apiId === "ka10004") return { status: 200, body: IP_REJECTED };
    return makeSyntheticMarketAnswer(request);
  };
  setupLinkedChartLayout(scenario, "D");

  const fallbackServed: string[] = [];
  scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === OTHER, () => {
    fallbackServed.push("bars");
    return {
      body: {
        symbol: OTHER,
        venue: "combined",
        period: "D",
        bars: [{ t: Date.parse("2026-11-06T00:00:00+09:00") / 1000, o: 198_000, h: 199_500, l: 197_500, c: 199_000, v: 9_000 }],
        current: null,
        nextBefore: null,
        seq: null,
      },
    };
  });
  scenario.on((url) => url.pathname === "/api/kiwoom-themes", () => {
    fallbackServed.push("themes");
    return {
      body: {
        periodDays: 1,
        fetchedAt: Date.parse("2026-11-09T10:05:00+09:00") / 1000,
        themes: [{ code: "777", name: "폴백테마", stockCount: 10, changeRate: 2.5, periodReturn: 4.1, rising: 8, falling: 2, leaders: ["SK하이닉스"] }],
        pages: 1,
        complete: true,
        skipped: 0,
      },
    };
  });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.on((url) => url.pathname === `/api/symbols/${OTHER}/order-book`, () => {
    fallbackServed.push("order-book");
    return {
      body: {
        symbol: OTHER,
        asks: levels(199_100, 100, 10),
        bids: levels(199_000, -100, 10),
        totalAskQuantity: 4_321,
        totalBidQuantity: 5_432,
        afterHoursAskQuantity: null,
        afterHoursBidQuantity: null,
        bookTime: "10:05:00",
        expected: null,
      },
    };
  });

  scenario.on((url) => url.pathname === `/api/symbols/${OTHER}/trades`, () => ({
    body: { symbol: OTHER, venue: "combined", trades: [], skippedRows: 0 },
  }));
  scenario.on((url) => url.pathname === `/api/symbols/${OTHER}/day-summary`, () => ({
    body: { symbol: OTHER, venue: "combined", price: 199_000, previousClose: 198_000, open: 198_500, high: 199_500, low: 197_500, volume: 9_000, tradeValueWon: 1_791_000_000, t: null },
  }));
  scenario.on((url) => url.pathname === `/api/symbols/${OTHER}/fundamentals`, () => ({
    body: { symbol: OTHER, upperLimit: 257_000, lowerLimit: 138_600, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null },
  }));

  await bootDirectReady(page, kiwoom, owners);

  await switchSymbol(page, OTHER);
  await expect(cell(page).locator("[data-bar-count]")).toHaveAttribute("data-last-close", "199000");

  await addWindow(page, /^테마 리더보드/);
  await expect(page.getByTestId("themes-window").getByTestId("theme-row-777")).toContainText("폴백테마");

  await addWindow(page, /^10호가/);
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");

  expect(new Set(fallbackServed)).toEqual(new Set(["bars", "themes", "order-book"]));
});

test.describe("정규장 마감 뒤 직결 KRX종가", () => {
  test.use({ clockStart: "20261109170000" });

  test("10호가창의 KRX종가는 직결 ka11081로 받고 ka10080과 프론트도어는 부르지 않는다", async ({ page, context, scenario, kiwoom, gateway, owners }) => {
    await showDirectMeta(context, gateway);
    kiwoom.apiAnswer = (request) => {
      if (request.apiId === "ka10095") {
        return {
          body: JSON.stringify({
            return_code: 0,
            return_msg: "",
            atn_stk_infr: [
              {
                stk_cd: `${CODE}_AL`,
                cur_prc: "+172000",
                base_pric: "170000",
                open_pric: "+171000",
                high_pric: "+172500",
                low_pric: "+170500",
                trde_qty: "100000",
                trde_prica: "17150",
                dt: "20261109",
                cntr_tm: "165500",
              },
            ],
          }),
        };
      }
      if (request.apiId === "ka11081") {
        return {
          body: JSON.stringify({
            return_code: 0,
            return_msg: "",
            result_list: [{ dt: "20261109", cur_prc: "-171700" }],
          }),
        };
      }
      return makeSyntheticMarketAnswer(request);
    };
    setupLinkedChartLayout(scenario, "D");
    await bootDirectReady(page, kiwoom, owners);

    const frontDoor: string[] = [];
    const watched = new Set([`/api/symbols/${CODE}/krx-close`, `/api/symbols/${CODE}/day-summary`]);
    page.on("request", (request) => {
      const pathname = new URL(request.url()).pathname;
      if (watched.has(pathname)) frontDoor.push(pathname);
    });

    await addWindow(page, /^10호가/);
    const krxCloseSlot = page.getByTestId("ladder-info").and(page.locator('[data-label="KRX종가"]'));
    await expect(krxCloseSlot.locator("b")).toHaveText("171,700");

    expect(kiwoom.apiRequests.some((r) => r.apiId === "ka10095")).toBe(true);
    const closeCall = kiwoom.apiRequests.find((r) => r.apiId === "ka11081");
    expect(closeCall?.body).toEqual({ stk_cd: CODE, base_dt: expect.stringMatching(/^\d{8}$/), upd_stkpc_tp: "1" });
    expect(kiwoom.apiRequests.filter((r) => r.apiId === "ka10080")).toEqual([]);
    expect(frontDoor).toEqual([]);
  });
});
