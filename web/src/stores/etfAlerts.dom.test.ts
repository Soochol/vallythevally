// @vitest-environment happy-dom
import { beforeEach, expect, test } from "vitest";
import type { EtfStockNews } from "../api/generated/EtfStockNews";
import { claimEtfNews, earliestFollowed, ETF_ALERTS_STORAGE_KEY, isUnseenRing, markEtfRingsSeen, parseEtfAlerts, setEtfAlertKinds, useEtfAlertsStore } from "./etfAlerts";

const SAMSUNG = { code: "005930", name: "삼성전자" };
const asked = new Set([SAMSUNG.code]);

const newsOn = (day: string, change: Partial<EtfStockNews["items"][number]> = {}): EtfStockNews => ({
  latestDay: day,
  items: [{ day, code: SAMSUNG.code, name: SAMSUNG.name, addedFunds: ["KODEX 가"], removedFunds: [], buyingEtfCount: 4, sellingEtfCount: 0, ...change }],
});

beforeEach(() => {
  localStorage.clear();
  useEtfAlertsStore.setState({ rules: [], rings: [], rungKeys: [] });
});

test("처음 확인은 날짜만 적고 다음 날 자료부터 울린다", async () => {
  setEtfAlertKinds(SAMSUNG, ["added", "removed"]);
  expect(await claimEtfNews(asked, newsOn("2026-12-22"))).toEqual([]);
  const rings = await claimEtfNews(asked, newsOn("2026-12-23"));
  expect(rings.map(({ kind, fundName, day }) => [kind, fundName, day])).toEqual([["added", "KODEX 가", "2026-12-23"]]);
});

test("같은 소식은 두 번 울리지 않고 고른 갈래만 울린다", async () => {
  setEtfAlertKinds(SAMSUNG, ["many-buying"]);
  await claimEtfNews(asked, newsOn("2026-12-22"));
  expect((await claimEtfNews(asked, newsOn("2026-12-23"))).map(({ kind, fundCount }) => [kind, fundCount])).toEqual([["many-buying", 4]]);
  expect(await claimEtfNews(asked, newsOn("2026-12-23"))).toEqual([]);
  expect(await claimEtfNews(asked, newsOn("2026-12-24", { buyingEtfCount: 2 }))).toEqual([]);
});

test("묻는 사이 더한 종목은 날짜를 앞당기지 않는다", async () => {
  setEtfAlertKinds({ code: "000660", name: "SK하이닉스" }, ["added"]);
  await claimEtfNews(asked, newsOn("2026-12-23"));
  expect(useEtfAlertsStore.getState().rules[0]!.followedSince).toBeNull();
  expect(earliestFollowed(useEtfAlertsStore.getState().rules)).toBeNull();
});

test("갈래를 모두 끄면 규칙이 없어지고 울린 알림은 본 것으로 바꿀 수 있다", async () => {
  setEtfAlertKinds(SAMSUNG, ["added"]);
  await claimEtfNews(asked, newsOn("2026-12-22"));
  await claimEtfNews(asked, newsOn("2026-12-23"));
  setEtfAlertKinds(SAMSUNG, []);
  expect(useEtfAlertsStore.getState().rules).toEqual([]);
  expect(useEtfAlertsStore.getState().rings.filter(isUnseenRing)).toHaveLength(1);
  markEtfRingsSeen();
  expect(parseEtfAlerts(localStorage.getItem(ETF_ALERTS_STORAGE_KEY)).rings.filter(isUnseenRing)).toHaveLength(0);
});

test("깨진 저장 값은 빈 알림으로 읽는다", () => {
  expect(parseEtfAlerts("{")).toEqual({ rules: [], rings: [], rungKeys: [] });
  expect(parseEtfAlerts(JSON.stringify({ rules: [{ code: 1 }], rings: [null] }))).toEqual({ rules: [], rings: [], rungKeys: [] });
});

test("같은 날 늦게 들어온 ETF만 이어서 울린다", async () => {
  setEtfAlertKinds(SAMSUNG, ["added", "many-buying"]);
  await claimEtfNews(asked, newsOn("2026-12-22"));
  expect(await claimEtfNews(asked, newsOn("2026-12-23", { buyingEtfCount: 1 }))).toHaveLength(1);
  const later = await claimEtfNews(asked, newsOn("2026-12-23", { addedFunds: ["KODEX 가", "TIGER 나"], buyingEtfCount: 3 }));
  expect(later.map(({ kind, fundName }) => [kind, fundName])).toEqual([["added", "TIGER 나"], ["many-buying", null]]);
});

test("갈래를 더하면 지난 소식으로 울리지 않고 그때부터 본다", async () => {
  setEtfAlertKinds(SAMSUNG, ["removed"]);
  await claimEtfNews(asked, newsOn("2026-12-22"));
  await claimEtfNews(asked, newsOn("2026-12-23"));
  setEtfAlertKinds(SAMSUNG, ["removed", "added"]);
  expect(await claimEtfNews(asked, newsOn("2026-12-23"))).toEqual([]);
  expect(await claimEtfNews(asked, newsOn("2026-12-24"))).toHaveLength(1);
});
