import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { DayHistory } from "../../api/generated/DayHistory";
import type { ForeignHoldingDay } from "../../api/generated/ForeignHoldingDay";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { InvestorDayHistory } from "../../api/generated/InvestorDayHistory";
import type { InvestorNetSharesDay } from "../../api/generated/InvestorNetSharesDay";
import type { KiwoomThemeList } from "../../api/generated/KiwoomThemeList";
import type { KiwoomThemeMembers } from "../../api/generated/KiwoomThemeMembers";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { TradeTape } from "../../api/generated/TradeTape";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { EngineHost } from "./host";
import { FakeClock, FakeSocket } from "./testkit";
import type { EngineMarketEvent, EngineMarketQuery, EngineMarketQueryOutcome } from "./types";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const KST_2026_11_09_10_01 = Date.UTC(2026, 10, 9, 1, 1, 0);

interface RecordedFetch {
  readonly atMs: number;
  readonly apiId: string;
  readonly continueKey: string | undefined;
}

function makeOrderBookBody(): string {
  const payload: Record<string, string | number> = {
    return_code: 0,
    return_msg: "",
    bid_req_base_tm: "093005",
    tot_sel_req: "1200",
    tot_buy_req: "1500",
    ovt_sel_req: "10",
    ovt_buy_req: "20",
    exp_cntr_pric: "71000",
    exp_cntr_qty: "50",
    sel_fpr_bid: "+71100",
    sel_fpr_req: "300",
    buy_fpr_bid: "+71000",
    buy_fpr_req: "400",
  };
  for (let rank = 2; rank <= 10; rank += 1) {
    payload[`sel_${rank}th_pre_bid`] = "";
    payload[`sel_${rank}th_pre_req`] = "";
    payload[`buy_${rank}th_pre_bid`] = "";
    payload[`buy_${rank}th_pre_req`] = "";
  }
  return JSON.stringify(payload);
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

interface ResponderReply {
  readonly status?: number;
  readonly body: string;
  readonly headers?: Record<string, string>;
}

describe("real WASM market REST cross-boundary verification", () => {
  const handles: EngineHandle[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.free();
  });

  function setupHost(
    responder: (apiId: string, body: string, continueKey: string | undefined) => ResponderReply,
  ) {
    const clock = new FakeClock();
    clock.nowMs = KST_2026_11_09_10_01;
    const handle = EngineHandle.withCapabilities(clock.nowMs, 5_000, false, false);
    handles.push(handle);
    const fetches: RecordedFetch[] = [];
    const results = new Map<number, EngineMarketQueryOutcome>();
    const host = new EngineHost(
      {
        engine: handle,
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        beforeOrderSend: async () => true,
        fetch: async (url, init) => {
          const apiId = init.headers["api-id"] ?? "";
          if (url.endsWith("/oauth2/token")) {
            return {
              status: 200,
              text: async () => JSON.stringify({ expires_dt: "20991231235959", token_type: "bearer", token: "TOK", return_code: 0, return_msg: "" }),
            };
          }
          const continueKey = init.headers["next-key"];
          fetches.push({ atMs: clock.nowMs, apiId, continueKey });
          const reply = responder(apiId, init.body ?? "", continueKey);
          return {
            status: reply.status ?? 200,
            headers: reply.headers ? new Headers(reply.headers) : undefined,
            text: async () => reply.body,
          };
        },
        openSocket: (url) => new FakeSocket(url),
        now: () => clock.nowMs,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      },
      (event) => {
        if (event.type === "market_query_result") {
          const marketEvent = event as EngineMarketEvent;
          results.set(marketEvent.request, marketEvent.outcome);
        }
      },
      () => undefined,
    );
    host.command({
      type: "add_key",
      id: "A".repeat(43),
      key: { broker: "kiwoom", label: "주", appKey: "K1", appSecret: "S1", accountNo: "50000001-00" },
    });
    return { clock, host, fetches, results };
  }

  test("round-trips today, past bars, investors, foreign holdings, and themes through real WASM", async () => {
    const invRow = (dt: string) => ({
      dt,
      cur_prc: "71000",
      flu_rt: "120",
      acc_trde_qty: "10000",
      acc_trde_prica: "710",
      ind_invsr: "-500",
      frgnr_invsr: "+300",
      orgn: "+200",
      fnnc_invt: "+100",
      insrnc: "0",
      invtrt: "+50",
      etc_fnnc: "0",
      bank: "0",
      penfnd_etc: "+50",
      samo_fund: "0",
      natn: "0",
      etc_corp: "0",
      natfor: "0",
    });

    let themeBadMode = false;
    const { host, results, clock } = setupHost((apiId, _body, continueKey): ResponderReply => {
      switch (apiId) {
        case "ka10080":
          if (continueKey === "MIN-2") {
            return {
              body: JSON.stringify({
                return_code: 0,
                return_msg: "",
                stk_min_pole_chart_qry: [{ cntr_tm: "20261109095700", open_pric: "70800", high_pric: "70900", low_pric: "70700", cur_prc: "70900", trde_qty: "150" }],
              }),
            };
          }
          return {
            headers: { "cont-yn": "Y", "next-key": "MIN-2" },
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_min_pole_chart_qry: [
                { cntr_tm: "20261109095900", open_pric: "71000", high_pric: "71100", low_pric: "70900", cur_prc: "71050", trde_qty: "100" },
                { cntr_tm: "20261109095800", open_pric: "70900", high_pric: "71000", low_pric: "70800", cur_prc: "71000", trde_qty: "200" },
              ],
            }),
          };
        case "ka10081":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_dt_pole_chart_qry: [{ dt: "20261106", open_pric: "70000", high_pric: "71000", low_pric: "69500", cur_prc: "70500", trde_qty: "1000" }],
            }),
          };
        case "ka10003":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              cntr_infr: [{ tm: "093005", cur_prc: "+71000", cntr_trde_qty: "+5", cntr_str: "105.00", stex_tp: "KRX" }],
            }),
          };
        case "ka10004":
          return { body: makeOrderBookBody() };
        case "ka10095":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              atn_stk_infr: [{ stk_cd: "005930_AL", cur_prc: "+71200", base_pric: "70500", open_pric: "+70800", high_pric: "+71500", low_pric: "+70700", trde_qty: "123456", trde_prica: "8800", dt: "20261109", cntr_tm: "093005" }],
            }),
          };
        case "ka11081":
          expect(JSON.parse(_body)).toEqual({ stk_cd: "005930", base_dt: "20261109", upd_stkpc_tp: "1" });
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              result_list: [{ dt: "20261109", cur_prc: "-171700" }],
            }),
          };
        case "ka10001":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_cd: "005930_AL",
              stk_nm: "삼성전자",
              mac: "4200000",
              flo_stk: "5969782",
              per: "14.50",
              pbr: "1.25",
              roe: "9.10",
              eps: "4900",
              bps: "56800",
              for_exh_rt: "52.30",
              crd_rt: "0.18",
              "250hgst": "88800",
              "250lwst": "49900",
              upl_pric: "91600",
              lst_pric: "49400",
            }),
          };
        case "ka90008":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_tm_prm_trde_trnsn: [{ tm: "093500", cur_prc: "+71200", prm_sell_qty: "100", prm_buy_qty: "300", prm_netprps_qty: "+200", prm_sell_amt: "7", prm_buy_amt: "21", prm_netprps_amt: "+14" }],
            }),
          };
        case "ka10008":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_frgnr: [{ dt: "20261109", poss_stkcnt: "3100000", wght: "52.10" }],
            }),
          };
        case "ka10059":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              stk_invsr_orgn: [invRow("20261109"), invRow("20261106")],
            }),
          };
        case "ka90001":
          if (themeBadMode) {
            return {
              headers: { "cont-yn": "Y" },
              body: JSON.stringify({
                return_code: 0,
                return_msg: "",
                thema_grp: [{ thema_grp_cd: "101", thema_nm: "반도체", stk_num: "20", flu_rt: "+3.50", rising_stk_num: "15", fall_stk_num: "5", dt_prft_rt: "+6.10", main_stk: "삼성전자" }],
              }),
            };
          }
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              thema_grp: [{ thema_grp_cd: "101", thema_nm: "반도체", stk_num: "20", flu_rt: "+3.50", rising_stk_num: "15", fall_stk_num: "5", dt_prft_rt: "+6.10", main_stk: "삼성전자" }],
            }),
          };
        case "ka90002":
          return {
            body: JSON.stringify({
              return_code: 0,
              return_msg: "",
              flu_rt: "+3.50",
              dt_prft_rt: "+6.10",
              thema_comp_stk: [{ stk_cd: "005930_AL", stk_nm: "삼성전자", cur_prc: "71,000", flu_sig: "2", flu_rt: "+2.10", acc_trde_qty: "10,000", dt_prft_rt_n: "+5.00" }],
            }),
          };
        default:
          return { status: 404, body: "{}" };
      }
    });

    await flushMicrotasks();

    const ask = async <T,>(request: number, query: EngineMarketQuery): Promise<T> => {
      host.command({ type: "query_market", request, query });
      await flushMicrotasks();
      const outcome = results.get(request);
      expect(outcome?.status, `request ${request}`).toBe("ok");
      return JSON.parse((outcome as Extract<EngineMarketQueryOutcome, { status: "ok" }>).json) as T;
    };

    const barsLatest = await ask<BarsPage>(1, { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: null, limit: 2 });
    expect(barsLatest.bars).toHaveLength(2);
    expect(barsLatest.nextBefore).toBe(barsLatest.bars[0]!.t);

    const barsPast = await ask<BarsPage>(2, { type: "bars", symbol: "005930", venue: "combined", period: "1m", before: barsLatest.nextBefore, limit: 2 });
    expect(barsPast.bars).toHaveLength(1);
    expect(barsPast.bars[0]!.c).toBe(70900);

    const dailyBars = await ask<BarsPage>(3, { type: "bars", symbol: "005930", venue: "krx", period: "D", before: null, limit: 10 });
    expect(dailyBars.bars).toHaveLength(1);
    expect(dailyBars.bars[0]!.c).toBe(70500);

    const tape = await ask<TradeTape>(4, { type: "trades", symbol: "005930", venue: "combined", limit: 200, pages: 1, minAmount: 0 });
    expect(tape.trades).toHaveLength(1);
    expect(tape.trades[0]!.price).toBe(71000);

    const book = await ask<OrderBook>(5, { type: "order_book", symbol: "005930", venue: "combined" });
    expect(book.asks[0]!.price).toBe(71100);
    expect(book.totalAskQuantity).toBe(1200);

    const summary = await ask<SymbolDaySummary>(6, { type: "day_summary", symbol: "005930", venue: "combined" });
    expect(summary.price).toBe(71200);

    const krxClose = await ask<SymbolKrxClose>(15, { type: "krx_close", symbol: "005930" });
    expect(krxClose).toEqual({ symbol: "005930", date: "2026-11-09", price: 171_700 });

    const fundamentals = await ask<Fundamentals>(7, { type: "fundamentals", symbol: "005930" });
    expect(fundamentals.per).toBe(14.5);

    const program = await ask<ProgramTradeTimeline>(8, { type: "program_trades", symbol: "005930", pages: null });
    expect(program.points).toHaveLength(1);
    expect(program.points[0]!.netAmount).toBe(14_000_000);

    const foreign = await ask<DayHistory<ForeignHoldingDay>>(9, { type: "foreign_holdings", symbol: "005930", from: "2026-11-06", to: "2026-11-09" });
    expect(foreign.days).toHaveLength(1);

    const invDays = await ask<InvestorDayHistory>(10, { type: "investor_days", symbol: "005930", from: "2026-11-06", to: "2026-11-09", unit: "amount" });
    expect(invDays.days).toHaveLength(2);

    const invShares = await ask<DayHistory<InvestorNetSharesDay>>(11, { type: "investor_net_shares", symbol: "005930", from: "2026-11-06", to: "2026-11-09" });
    expect(invShares.days).toHaveLength(2);
    expect(invShares.days[1]!.foreign).toBe(300);

    const themes = await ask<KiwoomThemeList>(12, { type: "kiwoom_themes", periodDays: 5, venue: "combined" });
    expect(themes.themes).toHaveLength(1);
    expect(themes.themes[0]!.code).toBe("101");

    const members = await ask<KiwoomThemeMembers>(13, { type: "kiwoom_theme_members", code: "101", periodDays: 5, venue: "combined" });
    expect(members.members).toHaveLength(1);
    expect(members.members[0]!.symbol).toBe("005930");

    themeBadMode = true;
    clock.advance(1_100);
    host.command({ type: "query_market", request: 14, query: { type: "kiwoom_themes", periodDays: 1, venue: "combined" } });
    await flushMicrotasks();
    expect(results.get(14)).toEqual({ status: "err", reason: "broker_unavailable" });

    host.dispose();
  });

  test("enforces ADR 0035 per-TR 3/s window for ka10004 across WASM host and fake clock", async () => {
    const { host, fetches, results, clock } = setupHost(() => ({ body: makeOrderBookBody() }));
    await flushMicrotasks();

    for (let i = 1; i <= 7; i += 1) {
      host.command({ type: "query_market", request: i, query: { type: "order_book", symbol: "005930", venue: "combined" } });
    }
    await flushMicrotasks();
    expect(fetches.filter((f) => f.apiId === "ka10004")).toHaveLength(3);
    expect(results.size).toBe(3);

    clock.advance(1_049);
    await flushMicrotasks();
    expect(fetches.filter((f) => f.apiId === "ka10004")).toHaveLength(3);

    clock.advance(1);
    await flushMicrotasks();
    expect(fetches.filter((f) => f.apiId === "ka10004")).toHaveLength(6);
    expect(results.size).toBe(6);

    clock.advance(1_050);
    await flushMicrotasks();
    expect(fetches.filter((f) => f.apiId === "ka10004")).toHaveLength(7);
    expect(results.size).toBe(7);

    const times = fetches.filter((f) => f.apiId === "ka10004").map((f) => f.atMs);
    for (const t of times) {
      expect(times.filter((x) => x >= t && x < t + 1_050).length).toBeLessThanOrEqual(3);
    }
    host.dispose();
  });
});
