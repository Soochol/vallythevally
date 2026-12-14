import type { Page } from "@playwright/test";
import type { Fill } from "../../src/api/generated/contract/Fill";
import type { FillDay } from "../../src/api/generated/contract/FillDay";
import { storeVaultKey } from "./direct-app";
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

export function kiwoomFillsOf(days: readonly FillDay[]): (request: ApiRequest) => ApiAnswer | undefined {
  return (request) => {
    if (request.apiId !== "kt00007") return undefined;
    const items = days.find((entry) => entry.day === request.body.ord_dt)?.items ?? [];
    return { body: JSON.stringify({ acnt_ord_cntr_prps_dtl: items.map(fillRow), return_code: 0, return_msg: "정상" }) };
  };
}

export const fillDaysAsked = (kiwoom: SyntheticKiwoom): string[] => kiwoom.apiRequests.filter((request) => request.apiId === "kt00007").map((request) => request.body.ord_dt ?? "");

export async function openDirectJournal(page: Page, kiwoom: SyntheticKiwoom): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await page.route("**/__e2e_seed__", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/__e2e_seed__");
  await storeVaultKey(page, KEY_ONE);
  await page.unroute("**/__e2e_seed__");
  await page.goto("/journal");
}
