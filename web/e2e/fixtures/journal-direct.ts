import type { Page } from "@playwright/test";
import type { Fill } from "../../src/api/generated/contract/Fill";
import type { FillDay } from "../../src/api/generated/contract/FillDay";
import { seedVaultKeys } from "./direct-app";
import type { ApiAnswer, ApiRequest, SyntheticKiwoom } from "./kiwoom-direct/synthetic";
import { ACCOUNT, KEY_ONE } from "./vault-engine";

const KST_OFFSET_MS = 9 * 3_600_000;

const kstClock = (atMs: number): string => new Date(atMs + KST_OFFSET_MS).toISOString().slice(11, 19);

const fillRow = (fill: Fill, index: number) => ({
  ord_no: String(index + 1).padStart(7, "0"),
  stk_cd: `A${fill.symbol}`,
  io_tp_nm: fill.side === "buy" ? "+매수" : "-매도",
  cntr_qty: String(fill.quantity),
  cntr_uv: String(fill.price),
  cnfm_tm: kstClock(fill.filledAtMs),
  dmst_stex_tp: fill.venue.toUpperCase(),
});

const ORDER_ROWS_QUERY = "1";

export function kiwoomFillsOf(days: readonly FillDay[]): (request: ApiRequest) => ApiAnswer | undefined {
  return (request) => {
    if (request.apiId !== "kt00007" || request.body.qry_tp === ORDER_ROWS_QUERY) return undefined;
    const items = days.find((entry) => entry.day === request.body.ord_dt)?.items ?? [];
    return { body: JSON.stringify({ acnt_ord_cntr_prps_dtl: items.map(fillRow), return_code: 0, return_msg: "정상" }) };
  };
}

export function kiwoomRealizedOf(days: readonly FillDay[], costOf: { readonly fee: number; readonly tax: number }): (request: ApiRequest) => ApiAnswer | undefined {
  return (request) => {
    if (request.apiId !== "ka10073") return undefined;
    const { strt_dt: from = "", end_dt: to = "" } = request.body;
    const rows = days.filter(({ day }) => day >= from && day <= to).flatMap(({ day, items }) => {
      const buy = items.find((fill) => fill.side === "buy")!;
      return items.filter((fill) => fill.side === "sell").map((fill) => ({
        dt: day,
        stk_cd: fill.symbol,
        cntr_qty: String(fill.quantity),
        buy_uv: String(buy.price),
        cntr_pric: String(fill.price),
        tdy_trde_cmsn: String(costOf.fee),
        tdy_trde_tax: String(costOf.tax),
      }));
    });
    return { body: JSON.stringify({ dt_stk_rlzt_pl: rows, return_code: 0, return_msg: "정상" }) };
  };
}

export const fillDaysAsked = (kiwoom: SyntheticKiwoom): string[] => kiwoom.apiRequests.filter((request) => request.apiId === "kt00007" && request.body.qry_tp !== ORDER_ROWS_QUERY).map((request) => request.body.ord_dt ?? "");

export const HISTORY_CLOCK_RATE = 20;

export async function openDirectJournal(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await seedVaultKeys(page, [KEY_ONE]);
  await page.goto("/journal");
}
