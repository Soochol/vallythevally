import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { bookFrame, IP_REJECTED, TOKEN_OK, tradeFrame } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, hubStreams, kstMs, marketLayout, OTHER, postToEngine, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { RequestsFixture } from "./fixtures/requests";
import { clickVaultButton, deleteVaultKey, waitVaultFrame } from "./fixtures/vault";
import { KEY_ONE, KEY_TWO } from "./fixtures/vault-engine";
import { activateWindow, cell, expect, openShellAlert, shellAlert } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneSettings } from "./phone";
import { accountMenuButton, accountPopover, newAccountButton, openSystemSettings } from "./system-menu";

const BOOK_KEY = `book|combined|${CODE}`;
const ETF = "069500";
const FORBIDDEN = /키움|한투|8005|8050|1904|점검|장애/;
const FORBIDDEN_TECHNICAL = /8005|8050|1904|점검|장애/;
const SINCE_MS = Date.parse("2026-12-06T10:05:00+09:00");

async function openWithKey(page: Page, withBook = true) {
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  if (withBook) {
    await activateWindow(page, /^10호가/);
    await expect(page.getByTestId("book-window")).toBeVisible();
  }
}

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const STATIC = path.resolve(process.env.VALLY_E2E_STATIC_DIR ?? "dist");

async function serveNextEngineVersion(page: Page) {
  await page.route(/\/assets\/vault-(?!shared)[^/]+\.js$/, async (route) => {
    const script = await readFile(path.join(STATIC, new URL(route.request().url()).pathname), "utf8");
    const next = script.replace(/\/assets\/worker-[\w-]+\.js/g, (url) => `${url}?next`);
    expect(next).not.toBe(script);
    await route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: next });
  });
}

async function openKeySettings(page: Page) {
  await openSystemSettings(page);
  await expect(page.getByTestId("direct-keys")).toBeVisible();
}

const rowOf = (page: Page) => page.getByTestId("direct-key-row");
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const brokerLink = (page: Page, name: RegExp) => page.getByTestId("direct-broker-links").getByRole("button", { name });
const rowManage = (page: Page, alias: string) => page.getByRole("button", { name: `${alias} 키 교체 · 삭제` });
const revealButton = (page: Page) => settingsDialog(page).getByRole("button", { name: /^계좌번호 (보이기|가리기)$/ });
const useSwitch = (page: Page, alias: string) => page.getByRole("switch", { name: `${alias} 이 기기에서 쓰기` });
const takeovers = (owners: { of(path: "claim"): { body: Record<string, unknown> }[] }) => owners.of("claim").filter((call) => call.body.takeover === true);

async function textsOf(page: Page, ids: string[]): Promise<string> {
  const parts: string[] = [];
  for (const id of ids) {
    const node = page.getByTestId(id);
    if ((await node.count()) > 0) parts.push(await node.first().innerText());
  }
  return parts.join("\n");
}

test("같은 계정의 앱이 쥔 키는 대화에서 가져오면 takeover claim 한 번에 토큰을 받고 호가가 직결로 온다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
  await showDirectMeta(context);
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: SINCE_MS } };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const dialog = page.getByTestId("key-owner-dialog");
  await expect(dialog).toContainText("이 키를 다른 곳에서 쓰고 있습니다(앱, 12월 6일 10:05 부터)");
  expect(await dialog.innerText()).not.toMatch(FORBIDDEN);
  expect(kiwoom.tokenRequests).toHaveLength(0);

  owners.answers.claim = { status: 200, body: { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 } };
  await page.getByRole("button", { name: "여기로 가져오기" }).click();
  await expect(dialog).toHaveCount(0);
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await expect.poll(() => takeovers(owners).length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
  await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(false);
});

test("대화에서 이 기기에서는 쓰지 않기를 고르면 토큰을 받지 않고, 키 목록에서 끄면 다시 claim해 토큰을 받는다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "web", sinceMs: SINCE_MS } };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  await expect(page.getByTestId("key-owner-dialog")).toContainText("다른 브라우저");
  await page.getByRole("radio", { name: "이 기기에서는 쓰지 않기" }).click();
  await page.getByRole("button", { name: "이 기기에서는 쓰지 않기" }).click();
  await expect(page.getByTestId("key-owner-dialog")).toHaveCount(0);
  expect(kiwoom.tokenRequests).toHaveLength(0);

  await openKeySettings(page);
  await expect(page.getByTestId("direct-key-state")).toHaveText("쓰지 않음");
  await expect(useSwitch(page, KEY_ONE.label)).toHaveAttribute("aria-checked", "false");
  expect(kiwoom.tokenRequests).toHaveLength(0);

  owners.answers.claim = { status: 200, body: { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 } };
  const claimsBefore = owners.of("claim").length;
  await useSwitch(page, KEY_ONE.label).click();
  await expect.poll(() => owners.of("claim").length).toBeGreaterThan(claimsBefore);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect(rowOf(page)).toHaveAttribute("data-state", "active");
  await expect(page.getByTestId("direct-key-state")).toHaveText("연결됨");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
});

test("키움이 IP를 거절하면 키움 묶음만 저절로 펼쳐지고 IP 확인 뒤 다시 연결하면 경고가 사라지고 접힌다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  const asked: string[] = [];
  await context.route("https://api.ipify.org/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" });
  });
  kiwoom.tokenBody = () => IP_REJECTED;
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [
    KEY_ONE,
    { broker: "kis", label: "한투 1", appKey: "SYNTH-KIS-APPKEY", appSecret: "SYNTH-KIS-SECRET", accountNo: "50000001-01" },
    { broker: "toss", label: "토스 1", appKey: "SYNTH-TOSS-APPKEY", appSecret: "SYNTH-TOSS-SECRET" },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" }).getByRole("button", { name: "확인" }).click();
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();

  await expect(shellAlert(page)).toHaveText("IP 등록 필요");
  await expect(page.getByTestId("direct-ip-chip")).toHaveCount(0);
  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);
  await openKeySettings(page);

  const dialog = settingsDialog(page);
  const kiwoomGroup = dialog.getByTestId("broker-group-kiwoom");
  const card = kiwoomGroup.getByTestId("direct-ip-card");
  await expect(kiwoomGroup.getByTestId("direct-seat-total")).toHaveText("실시간 멈춤");
  await expect(card).toHaveText("키움이 이 PC의 IP를 거절했습니다. 등록한 뒤 다시 연결하세요");
  await expect(kiwoomGroup.getByTestId("ip-value")).toHaveText("확인 전");
  await expect(kiwoomGroup).toContainText("외부 확인 서비스를 부릅니다");
  await expect(dialog.getByTestId("broker-ip-panel-kis")).toHaveCount(0);
  await expect(dialog.getByTestId("broker-ip-panel-toss")).toHaveCount(0);
  expect(asked).toEqual([]);
  expect(await card.innerText()).not.toMatch(FORBIDDEN_TECHNICAL);

  await kiwoomGroup.getByRole("button", { name: "IP 확인" }).click();
  await expect(kiwoomGroup.getByTestId("ip-value")).toHaveText("203.0.113.7");
  await expect(kiwoomGroup.getByRole("button", { name: "복사" })).toBeVisible();
  await expect(kiwoomGroup.getByRole("button", { name: "다시 확인" })).toBeVisible();
  expect(asked).toEqual(["https://api.ipify.org/"]);
  await dialog.screenshot({ path: "../target/ux-screens/broker-ip-refused.png" });

  kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  await kiwoomGroup.getByRole("button", { name: "다시 연결" }).click();
  await expect(card).toHaveCount(0);
  await expect(dialog.getByTestId("broker-ip-panel-kiwoom")).toHaveCount(0);
  await expect(kiwoomGroup.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(shellAlert(page)).toHaveCount(0);
  sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
  await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
});

test("실시간 종목 수를 넘으면 위 막대 경고에 못 보는 종목 수와 계좌 연결 안내가 뜬다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: OTHER, period: "D" } });
  await openWithKey(page);
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);
  await expect(shellAlert(page)).toHaveCount(0);

  const fillers = Array.from({ length: 197 }, (_, index) => `${100_000 + index}`);
  await postToEngine(page, { type: "command", id: 900, command: { type: "want_symbols", symbols: [CODE, ...fillers, OTHER] } });
  await expect(shellAlert(page)).toHaveAttribute("data-alert", "overflow");
  await expect(shellAlert(page)).toHaveText("실시간으로 못 보는 종목 1");
  const popover = await openShellAlert(page);
  await expect(popover).toContainText("실시간은 198종목까지입니다. 키움 계좌를 더 연결하면 늘어납니다");
  await expect(popover.getByTestId("shell-alert-meta")).toHaveText("198 / 198종목 사용 중");
  await expect(popover.getByTestId("shell-alert-stopped")).toContainText("실시간으로 못 보는 종목 1개");
  await popover.screenshot({ path: "../target/ux-screens/shell-alert-overflow.png" });
  await popover.getByRole("button", { name: "계좌 연결" }).click();
  await expect(popover).toHaveCount(0);
  await expect(page.getByTestId("direct-keys")).toBeVisible();
});

test("전에 중계 우선을 켜 둔 브라우저도 허브가 거절한 ETF를 직결 체결로 받고 배지가 없으며 등록 종목 수가 일치한다", async ({ page, context, scenario, kiwoom, hub }) => {
  hub.rejects.set(ETF, "not_collected");
  await showDirectMeta(context);
  await context.addInitScript(() => localStorage.setItem("tikk.directLight", "on"));
  scenario.reply(`/api/symbols/${ETF}`, { body: { code: ETF, name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } });
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [ETF, CODE, OTHER] }] });
  scenario.on((url) => url.pathname === "/api/quotes", (request) => ({
    body: (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean).map((symbol) => ({
      symbol, price: symbol === ETF ? 35_400 : 70_000, change: 0, changeRate: 0, volume: 1_000_000, t: kstMs("09:59:50") / 1000, source: "polled", venue: "combined",
    })),
  }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);

  const row = page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${ETF}"]`);
  await expect(row).toContainText("35,400");
  await expect.poll(() => registeredSymbols(kiwoom).has(ETF)).toBe(true);
  sendTo(kiwoom, KEY_ONE.appKey, tradeFrame(ETF, 35_650, { "11": "+650", "13": "1200000" }));
  await expect(row).toContainText("35,650");
  await expect(row.locator(".bg-warning")).toHaveCount(0);

  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);
  await expect(shellAlert(page)).toHaveCount(0);
  expect(registeredSymbols(kiwoom)).toEqual(new Set([ETF, CODE, OTHER]));
});

test("증권사 · 계좌에는 이 PC의 IP 줄과 메뉴·큰 숫자·점선·리트레이딩 중계가 없고 머리에 계좌번호 보기와 계좌 연결이 있다", async ({ page, context, scenario }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await openKeySettings(page);
  const dialog = settingsDialog(page);
  const links = page.getByTestId("direct-broker-links");
  await expect(links.getByRole("button")).toHaveText([/^다른 기기에서도 쓰기/]);
  await expect(links.getByRole("button", { name: /^이 PC의 IP/ })).toHaveCount(0);
  await expect(revealButton(page)).toHaveText("계좌번호 보이기");
  await expect(revealButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.getByRole("button", { name: "계좌 연결" })).toBeVisible();
  await expect(useSwitch(page, KEY_ONE.label)).toContainText("이 기기에서 쓰기");
  await expect(rowManage(page, KEY_ONE.label)).toBeVisible();
  await expect(dialog.locator(".bk-num")).toHaveCount(0);
  await expect(dialog.locator(".bk-line")).toHaveCount(0);
  await expect(page.getByTestId("direct-keys")).not.toContainText("리트레이딩 중계");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId("direct-keys").getByRole("button", { name: /더 보기/ })).toHaveCount(0);
});

test("키 스위치를 끄면 쓰지 않음과 실시간 0종목이 보이고, 켜면 연결됨과 실시간 198종목으로 돌아온다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await openKeySettings(page);
  const row = rowOf(page);
  await expect(row).toHaveAttribute("data-link", "direct");
  await expect(page.getByTestId("direct-key-state")).toHaveText("연결됨");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
  await page.getByTestId("direct-keys").screenshot({ path: "../target/ux-screens/direct-keys-panel.png" });

  await useSwitch(page, KEY_ONE.label).click();
  await expect(row).toHaveAttribute("data-link", "relay");
  await expect(page.getByTestId("direct-key-state")).toHaveText("쓰지 않음");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 0종목");
  await expect.poll(() => owners.of("release").length).toBeGreaterThan(0);

  owners.answers.claim = { status: 200, body: { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 } };
  await page.getByRole("button", { name: `${KEY_ONE.label} 쓰지 않음` }).click();
  await expect(row).toHaveAttribute("data-link", "direct");
  await expect(page.getByTestId("direct-key-state")).toHaveText("연결됨");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
});

test("다른 곳에서 쓰는 중이라고 적힌 줄을 누르면 takeover claim 한 번으로 이 기기가 가져와 직결로 돌아온다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: SINCE_MS } };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await expect(page.getByTestId("key-owner-dialog")).toBeVisible();
  await page.getByRole("radio", { name: "지금은 그대로 두기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "지금은 그대로 두기" }).click();
  await openKeySettings(page);
  await expect(rowOf(page)).toHaveAttribute("data-link", "relay");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 0종목");
  expect(kiwoom.tokenRequests).toHaveLength(0);
  expect(takeovers(owners)).toHaveLength(0);

  owners.answers.claim = { status: 200, body: { state: "owned", beatEveryMs: 30_000, staleAfterMs: 90_000 } };
  await page.getByRole("button", { name: `${KEY_ONE.label} 다른 곳에서 쓰는 중` }).click();
  await expect.poll(() => takeovers(owners).length).toBe(1);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await expect(rowOf(page)).toHaveAttribute("data-link", "direct");
  await expect(page.getByTestId("direct-key-state")).toHaveText("연결됨");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
});

test("키 확인 필요라고 적힌 줄을 누르면 그 계좌의 상세가 열리고 키 칸이 보인다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  kiwoom.tokenBody = () => JSON.stringify({ return_code: 3, return_msg: "인증에 실패했습니다[8002:AppKey 인증실패]" });
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await expect.poll(() => kiwoom.tokenRequests.length).toBeGreaterThan(0);
  await openKeySettings(page);
  await expect(rowOf(page)).toHaveAttribute("data-link", "relay");
  await expect(page.getByTestId("direct-key-state")).toHaveText("키 확인 필요");
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 0종목");
  await page.getByRole("button", { name: `${KEY_ONE.label} 키 확인 필요` }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(settingsDialog(page).getByRole("heading", { name: KEY_ONE.label, level: 2 })).toBeVisible();
  await expect(settingsDialog(page).locator('iframe[title="증권사 키 금고"]')).toBeVisible();
});

test("키움·한국투자·토스 계좌는 증권사별 묶음으로 나뉘고 각 묶음의 IP 등록에서 IP·등록 위치·포털을 바로 본다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  const asked: string[] = [];
  await context.route("https://api.ipify.org/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" });
  });
  kiwoom.accounts = { [KEY_ONE.appKey]: "5000000011", [KEY_TWO.appKey]: "5000002711" };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [
    KEY_ONE,
    KEY_TWO,
    { broker: "kis", label: "한투 1", appKey: "SYNTH-KIS-APPKEY", appSecret: "SYNTH-KIS-SECRET", accountNo: "50000001-01" },
    { broker: "toss", label: "토스 1", appKey: "SYNTH-TOSS-APPKEY", appSecret: "SYNTH-TOSS-SECRET" },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" }).getByRole("button", { name: "확인" }).click();
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);
  await openKeySettings(page);

  const dialog = settingsDialog(page);
  const kiwoomGroup = dialog.getByTestId("broker-group-kiwoom");
  const kisGroup = dialog.getByTestId("broker-group-kis");
  const tossGroup = dialog.getByTestId("broker-group-toss");

  await expect(kiwoomGroup.getByRole("heading", { name: "키움증권", level: 3 })).toBeVisible();
  await expect(kisGroup.getByRole("heading", { name: "한국투자증권", level: 3 })).toBeVisible();
  await expect(tossGroup.getByRole("heading", { name: "토스증권", level: 3 })).toBeVisible();
  await expect(kiwoomGroup.getByTestId("direct-seat-total")).toHaveText("실시간 396종목");
  await expect(kiwoomGroup.getByTestId("direct-key-row")).toHaveCount(2);
  await expect(kisGroup.getByTestId("direct-key-row")).toHaveCount(1);
  await expect(tossGroup.getByTestId("direct-key-row")).toHaveCount(1);
  await expect(kiwoomGroup).toContainText(KEY_ONE.label);
  await expect(kiwoomGroup).toContainText(KEY_TWO.label);
  await expect(kiwoomGroup).not.toContainText("한투 1");
  await expect(kisGroup).toContainText("한투 1");
  await expect(kisGroup).not.toContainText(KEY_ONE.label);
  await expect(tossGroup).toContainText("토스 1");
  await expect(tossGroup).not.toContainText("한투 1");

  await dialog.screenshot({ path: "../target/ux-screens/broker-groups-dark.png" });

  await dialog.getByRole("tab", { name: "화면" }).click();
  await dialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: "화이트", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await dialog.getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await expect(kiwoomGroup).toBeVisible();
  await dialog.screenshot({ path: "../target/ux-screens/broker-groups-light.png" });

  expect(asked).toEqual([]);
  await kiwoomGroup.getByRole("button", { name: "IP 등록" }).click();
  const kiwoomIp = kiwoomGroup.getByTestId("broker-ip-panel-kiwoom");
  await expect(kiwoomIp.getByTestId("ip-value")).toHaveText("확인 전");
  await expect(kiwoomIp).toContainText("계좌 App Key 관리 탭 > IP 등록현황");
  await expect(kiwoomIp.getByRole("link", { name: "키움 포털 열기" })).toHaveAttribute("href", "https://openapi.kiwoom.com/mgmt/VOpenApiRegView");
  await kiwoomIp.getByRole("button", { name: "IP 확인" }).click();
  await expect(kiwoomIp.getByTestId("ip-value")).toHaveText("203.0.113.7");
  await expect(kiwoomIp.getByRole("button", { name: "복사" })).toBeVisible();
  await expect(kiwoomIp.getByRole("button", { name: "다시 확인" })).toBeVisible();
  expect(asked).toEqual(["https://api.ipify.org/"]);
  await dialog.screenshot({ path: "../target/ux-screens/broker-ip-expanded.png" });

  await kisGroup.getByRole("button", { name: "IP 등록" }).click();
  const kisIp = kisGroup.getByTestId("broker-ip-panel-kis");
  await expect(kisIp.getByTestId("ip-value")).toHaveText("203.0.113.7");
  await expect(kisIp).toContainText("앱키 발급 화면 > 허용 IP");
  await expect(kisIp).toContainText("IP 등록이 꼭 필요한지는 확인되지 않았습니다");
  await expect(kisIp.getByRole("link", { name: "한국투자 포털 열기" })).toHaveAttribute("href", "https://apiportal.koreainvestment.com");

  await tossGroup.getByRole("button", { name: "IP 등록" }).click();
  const tossIp = tossGroup.getByTestId("broker-ip-panel-toss");
  await expect(tossIp.getByTestId("ip-value")).toHaveText("203.0.113.7");
  await expect(tossIp).toContainText("설정 > Open API > 허용 IP 관리");
  await expect(tossIp.getByRole("link", { name: "토스 포털 열기" })).toHaveAttribute("href", "https://tossinvest.com");
});

const keyCard = (page: Page) => accountPopover(page).getByRole("region", { name: "시세 연결" });
const quoteState = (page: Page) => accountPopover(page).getByTestId("me-quote-state");

test("알림과 계정 팝오버의 연결 알림은 키가 없으면 등록을 안내하고 저장한 키가 토큰을 받으면 연결됨이다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await accountMenuButton(page).click();
  await expect(keyCard(page)).toContainText("시세 연결 키 없음");
  await expect(keyCard(page).getByRole("button", { name: "키 등록 시작" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(kiwoom.tokenRequests).toHaveLength(0);

  await storeVaultKey(page, KEY_ONE);
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await accountMenuButton(page).click();
  await expect(quoteState(page)).toHaveText("시세 연결됨");
  await expect(keyCard(page)).toHaveCount(0);
  expect(await accountPopover(page).innerText()).not.toMatch(FORBIDDEN);
});

test("배포 전에 연 탭이 연결을 쥐고 있으면 새 탭은 그 탭을 새로고침하라고 안내하고, 그 탭을 닫으면 저절로 이어진다", async ({ page: oldTab, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(oldTab, false);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);

  const newTab = await context.newPage();
  await serveNextEngineVersion(newTab);
  await newTab.setViewportSize({ width: 1440, height: 900 });
  await newTab.goto("/chart");
  await expect(cell(newTab)).toHaveAttribute("aria-busy", "false");
  await openKeySettings(newTab);
  const notice = newTab.getByTestId("direct-keys").getByText(/이전 버전으로 열린 다른 탭이 연결을 쓰고 있습니다/);
  await expect(notice).toBeVisible();
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await newTab.screenshot({ path: path.join(EVIDENCE_DIR, "engine-held-by-old-tab.png") });
  expect(kiwoom.tokenRequests).toHaveLength(1);

  await oldTab.close();
  await expect(rowOf(newTab)).toHaveCount(1);
  await expect(notice).toHaveCount(0);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(2);
});

test("알림과 계정 팝오버의 연결 알림은 발급이 막히면 IP 등록 안내 하나만 보인다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  kiwoom.tokenBody = () => IP_REJECTED;
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page);
  await expect(shellAlert(page)).toHaveText("IP 등록 필요");
  await accountMenuButton(page).click();
  const ipCard = accountPopover(page).getByRole("region", { name: "IP 등록 필요" });
  await expect(ipCard.getByTestId("ip-register-steps").getByRole("button", { name: "IP 확인" })).toBeVisible();
  await expect(keyCard(page)).toHaveCount(0);
  await expect(quoteState(page)).toHaveCount(0);
});

test("meta tikk-direct가 없으면 새 화면이 하나도 없다", async ({ page, scenario, owners }) => {
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: SINCE_MS } };
  await openWithKey(page, false);
  await openSystemSettings(page);
  await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
  for (const id of ["key-owner-dialog", "direct-keys", "direct-ip-card", "direct-ip-chip", "direct-seat-chip"]) await expect(page.getByTestId(id)).toHaveCount(0);
  expect(owners.calls).toEqual([]);
});

test("새 화면의 글에는 증권사 이름·코드·점검·장애 표현이 없다", async ({ page, context, scenario, kiwoom, owners }) => {
  await showDirectMeta(context);
  owners.answers.claim = { status: 409, body: { code: "key_in_use", place: "app", sinceMs: SINCE_MS } };
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await expect(page.getByTestId("key-owner-dialog")).toBeVisible();
  expect(await textsOf(page, ["key-owner-dialog"])).not.toMatch(FORBIDDEN);
  await page.getByRole("radio", { name: "지금은 그대로 두기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "지금은 그대로 두기" }).click();
  await openKeySettings(page);
  const panel = await page.getByTestId("direct-keys").evaluate((node) =>
    Array.from(node.querySelectorAll("*"))
      .filter((child) => child.children.length === 0 && !child.closest("[data-testid='direct-key-row']") && !child.matches(".sys-group-head h3"))
      .map((child) => child.textContent ?? "")
      .join("\n"),
  );
  expect(panel).not.toMatch(FORBIDDEN);
  void kiwoom;
});

test("설정 패널에서 키를 더하고 지우면 새로고침 없이 실시간 종목 수가 바뀐다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);

  await openSystemSettings(page);
  const settings = settingsDialog(page);
  await newAccountButton(settings).click();
  const frame = await waitVaultFrame(settings, "add");
  await frame.getByRole("textbox", { name: "키 이름" }).fill(KEY_ONE.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(KEY_ONE.appKey);
  await frame.getByLabel("시크릿").fill(KEY_ONE.appSecret);
  await clickVaultButton(settings, "add", "키움 키 저장");
  await expect(settings.getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
  await settings.getByRole("button", { name: "닫기" }).click();

  await expect.poll(() => kiwoom.tokenRequests.filter((request) => request.appKey === KEY_ONE.appKey).length).toBe(1);
  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);
  await accountMenuButton(page).click();
  await expect(quoteState(page)).toHaveText("시세 연결됨");
  await page.keyboard.press("Escape");

  await openKeySettings(page);
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
  await settingsDialog(page).getByRole("button", { name: "닫기" }).click();

  await storeVaultKey(page, KEY_TWO);
  await expect.poll(() => kiwoom.tokenRequests.filter((request) => request.appKey === KEY_TWO.appKey).length).toBe(1);

  await openKeySettings(page);
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 396종목");
  await expect(rowOf(page)).toHaveCount(2);
  await expect(page.locator('iframe[title="증권사 키 금고"]')).toHaveCount(0);
  await rowManage(page, KEY_TWO.label).click();
  const dialog = settingsDialog(page);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog.getByRole("heading", { name: KEY_TWO.label, level: 2 })).toBeVisible();
  await deleteVaultKey(dialog, "key");
  await expect(dialog.getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "키를 삭제했습니다" })).toBeVisible();
  await expect(rowOf(page)).toHaveCount(1);
  await expect(page.getByTestId("direct-seat-total")).toHaveText("실시간 198종목");
  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(page.getByTestId("direct-seat-chip")).toHaveCount(0);
});

test("설정 탭은 계좌마다 한 줄이고, 머리 계좌번호 보이기는 새로고침 뒤에도 이 브라우저에 남는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  kiwoom.accounts = { [KEY_ONE.appKey]: "5012345611" };
  await openWithKey(page, false);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await openKeySettings(page);

  await expect(rowOf(page)).toHaveCount(1);
  const account = page.getByTestId("direct-key-account");
  await expect(account).toHaveText("****-**56");
  const settings = page.getByRole("dialog", { name: "시스템 설정" });
  await expect(settings.getByRole("tabpanel")).not.toContainText(/서버 저장/);
  await expect(page.locator('iframe[title="증권사 키 금고"]')).toHaveCount(0);

  await expect(revealButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(revealButton(page)).toHaveText("계좌번호 보이기");
  await revealButton(page).click();
  await expect(revealButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(revealButton(page)).toHaveText("계좌번호 가리기");
  await expect(account).toHaveText("5012-3456");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openKeySettings(page);
  await expect(account).toHaveText("5012-3456");
  await expect(revealButton(page)).toHaveAttribute("aria-pressed", "true");
  await revealButton(page).click();
  await expect(account).toHaveText("****-**56");
});

test("IP가 막힌 계좌 줄의 IP 등록 필요를 누르면 같은 화면에서 키움 IP 칸이 펼쳐진 상태가 유지된다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  kiwoom.tokenBody = () => IP_REJECTED;
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page);
  await openKeySettings(page);
  await expect(page.getByTestId("direct-key-state")).toHaveText("IP 등록 필요");
  await expect(settingsDialog(page).getByTestId("direct-ip-card")).toBeVisible();
  await page.getByRole("button", { name: `${KEY_ONE.label} IP 등록 필요` }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(settingsDialog(page).getByRole("heading", { name: "증권사 · 계좌", level: 2 })).toBeVisible();
  await expect(settingsDialog(page).getByTestId("broker-ip-panel-kiwoom")).toBeVisible();
});

test("휴대폰에서는 여러 증권사 묶음과 펼친 IP 칸이 390px에서 가로로 넘치지 않고 누르는 곳이 44px 이상이다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" }));
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  new RequestsFixture(scenario);
  await seedVaultKeys(page, [
    KEY_ONE,
    { broker: "kis", label: "한투 1", appKey: "SYNTH-KIS-APPKEY", appSecret: "SYNTH-KIS-SECRET", accountNo: "50000001-01" },
    { broker: "toss", label: "토스 1", appKey: "SYNTH-TOSS-APPKEY", appSecret: "SYNTH-TOSS-SECRET" },
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?tab=me");
  await page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" }).getByRole("button", { name: "확인" }).click();
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await openPhoneSettings(page, "증권사 · 계좌");
  await expect(rowOf(page)).toHaveCount(3);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  await page.getByTestId("broker-group-kiwoom").getByRole("button", { name: "IP 등록" }).click();
  await expect(page.getByTestId("broker-ip-panel-kiwoom")).toBeVisible();
  await page.getByTestId("broker-ip-panel-kiwoom").getByRole("button", { name: "IP 확인" }).click();
  await expect(page.getByTestId("ip-value")).toHaveText("203.0.113.7");
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await page.screenshot({ path: "../target/ux-screens/broker-groups-phone.png" });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("설정 탭의 다른 기기에서도 쓰기 줄은 창에서 금고 비밀번호를 받아 암호화해 올린다", async ({ page, context, gateway, scenario, kiwoom }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await openWithKey(page, false);
  await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
  await openKeySettings(page);
  await brokerLink(page, /^다른 기기에서도 쓰기/).click();
  const dialog = settingsDialog(page);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog.getByRole("heading", { name: "다른 기기에서도 쓰기", level: 2 })).toBeVisible();
  await dialog.getByRole("button", { name: "서버에 저장" }).click();
  const frame = await waitVaultFrame(dialog, "sync");
  const password = "합성-동기화-비밀번호-바람";
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await clickVaultButton(dialog, "sync", "암호화해 올리기", { waitHidden: true });
  await expect(dialog.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");
  expect(gateway.blobRequests.filter((request) => request.method === "PUT")).toHaveLength(1);
});
