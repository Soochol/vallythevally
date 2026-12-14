import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { ACK_OK, bookFrame, IP_REJECTED, OPEN_PAGE, OPEN_ROW, TOKEN_OK, type SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, CHART_SETTINGS, hubStreams, kstMs, marketLayout, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, storeVaultKey, test, timedTrade } from "./fixtures/direct-app";
import { clickVaultButton, waitVaultFrame } from "./fixtures/vault";
import { ACCOUNT, KEY_ONE, userTail } from "./fixtures/vault-engine";
import { activateWindow, cell, DEFAULT_LAYOUT_ID, expect, fixedWait, type Scenario } from "./harness";
import { BASE, cellAt, center, chipAt, dragChip, openOrderWindow, status, win } from "./order-window";

const BOOK_KEY = `book|combined|${CODE}`;
const FORBIDDEN = /8005|8050|1904|점검|장애/;
const BROKER_NAMES = /키움|한투|한국투자/;
const APP_ONLY = "이 계좌는 데스크톱 앱에서 볼 수 있습니다";
const BIG_POWER = JSON.stringify({ aplc_rt: "100.00", min_ord_alow_amt: "100000000", min_ord_alowq: "1000", entr: "100000000", uncla: "0", return_code: 0, return_msg: "정상" });
const LOST = { status: 502, body: "{}" };
const KIS_ACCOUNT = "12345678-01";
const KIS_KEY = { broker: "kis" as const, label: "한투 보조", appKey: "SYNTH-KIS-APPKEY-01", appSecret: "SYNTH-KIS-SECRET-01", accountNo: KIS_ACCOUNT };

type Answer = SyntheticKiwoom["apiAnswer"];

function answering(kiwoom: SyntheticKiwoom, answer: Answer = () => undefined): void {
  kiwoom.apiAnswer = (request) => answer(request) ?? (request.apiId === "kt00011" ? { body: BIG_POWER } : undefined);
}

const nowTm = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(11, 19).replaceAll(":", "");
const count = (kiwoom: SyntheticKiwoom, apiId: string): number => kiwoom.apiRequests.filter((request) => request.apiId === apiId).length;
const accountEvent = (orderNo: string): string => JSON.stringify({ trnm: "REAL", data: [{ type: "00", item: "", values: { "9201": ACCOUNT, "9203": orderNo, "913": "접수", "915": "+0" } }] });

async function openMarket(page: Page, withBook: boolean): Promise<void> {
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  if (withBook) {
    await activateWindow(page, /^10호가/);
    await expect(page.getByTestId("book-window")).toBeVisible();
  }
}

async function openOrders(page: Page, scenario: Scenario, kiwoom: SyntheticKiwoom): Promise<void> {
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
  await seedVaultKeys(page, [KEY_ONE]);
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
  await activateWindow(page, "호가주문");
  await expect(win(page)).toBeVisible();
  await expect(win(page)).toContainText(`****-**${userTail(ACCOUNT)}`);
}

function withPortfolioWindow(scenario: Scenario): void {
  const saved = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: CHART_SETTINGS },
    { id: "pf", link: null, kind: "portfolio" },
  ];
  scenario.documents.saveLayout({ ...saved, windows, placement: {}, revision: saved.revision + 1 });
}

const placedAt = (price: number, orderNo = "0000999") => ({ ...OPEN_ROW(orderNo, 10, 10), ord_pric: String(price) });

function suite(withGateway: boolean): void {
  test.describe(withGateway ? "tikk-gw 있음" : "tikk-gw 없음", () => {
    const gwTickets: string[] = [];
    test.beforeEach(async ({ context, kiwoom, gateway }) => {
      gwTickets.length = 0;
      gateway.direct = true;
      answering(kiwoom);
      if (!withGateway) return;
      await context.addInitScript(() => {
        const add = () => {
          if (!document.head) return false;
          if (document.querySelector('meta[name="tikk-gw"]')) return true;
          const meta = document.createElement("meta");
          meta.name = "tikk-gw";
          meta.content = "wss://gw.tikk.test/v1/gateway";
          document.head.append(meta);
          return true;
        };
        if (!add()) {
          const observer = new MutationObserver(() => {
            if (add()) observer.disconnect();
          });
          observer.observe(document, { childList: true, subtree: true });
        }
      });
      await context.route(/\/v1\/tickets$/, async (route) => {
        const body = route.request().postDataJSON() as { audience?: string };
        if (body.audience === "gw") gwTickets.push("gw");
        return route.fallback();
      });
    });
    test.afterEach(({ gateway }) => {
      expect(gateway.gatewayRequests).toEqual([]);
      expect(gwTickets).toEqual([]);
    });

    test("키 주인이 되어 토큰 1회로 호가가 직결로 오고 허브 구독이 없으며 자리 칩은 계좌 1개 · 198이다", async ({ page, context, scenario, kiwoom, hub, owners }) => {
      await showDirectMeta(context);
      marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
      await openMarket(page, true);
      await expect.poll(() => owners.of("claim").length).toBe(1);
      await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
      await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
      sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
      await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
      await expect.poll(() => hubStreams(hub).includes(BOOK_KEY)).toBe(false);
      await expect(page.getByTestId("direct-seat-chip")).toHaveText("실시간 · 계좌 1개 · 198×1");
      expect(kiwoom.tokenRequests).toHaveLength(1);
    });

    test("주문은 의도 감사, 합성 증권사 주문, 결과 감사 순으로 나가고 정정 한 번과 취소 한 번이 이어진다", async ({ page, context, scenario, kiwoom, audits }) => {
      let intentsWhenOrdered = -1;
      answering(kiwoom, (request) => {
        if (request.apiId === "kt10000") {
          intentsWhenOrdered = audits.of("intent").length;
          return { body: ACK_OK("0000999") };
        }
        if (request.apiId === "kt10002") return { body: ACK_OK("0001000") };
        if (request.apiId === "ka10075") return { body: OPEN_PAGE(count(kiwoom, "kt10000") > 0 ? [placedAt(BASE)] : []) };
        return undefined;
      });
      await showDirectMeta(context);
      await openOrders(page, scenario, kiwoom);
      await cellAt(page, "buy", BASE).dblclick();
      await expect(status(page)).toContainText("접수 · 매수 10 · 70,000원");
      expect(intentsWhenOrdered).toBe(1);
      await expect.poll(() => audits.of("result").length).toBe(1);
      expect(audits.sequence.filter((path) => path !== "ledger").slice(0, 3)).toEqual(["intent", "send-started", "result"]);

      sendTo(kiwoom, KEY_ONE.appKey, accountEvent("0000999"));
      await expect(chipAt(page, "buy", BASE)).toHaveCount(1);
      await dragChip(page, chipAt(page, "buy", BASE), await center(cellAt(page, "buy", BASE - 100)));
      await expect.poll(() => count(kiwoom, "kt10002")).toBe(1);
      await expect(status(page)).toContainText("접수 · 정정");
      answering(kiwoom, (request) => (request.apiId === "ka10075" ? { body: OPEN_PAGE([placedAt(BASE - 100, "0001000")]) } : undefined));
      sendTo(kiwoom, KEY_ONE.appKey, accountEvent("0001000"));
      await expect(chipAt(page, "buy", BASE - 100)).toHaveCount(1);

      await chipAt(page, "buy", BASE - 100).click({ button: "right" });
      await page.getByRole("menu", { name: "주문 목록" }).getByRole("menuitem", { name: /^10 취소/ }).first().click();
      await expect.poll(() => count(kiwoom, "kt10003")).toBe(1);
      expect(count(kiwoom, "kt10000")).toBe(1);
      expect(count(kiwoom, "kt10002")).toBe(1);
    });

    if (!withGateway) return;

    test("진행 중 1분봉은 직결 체결로 자라고 지난 분봉은 서버에서 오며 게이트웨이 bars 요청은 없다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      const served: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/bars") served.push(request.url());
      });
      marketLayout(scenario, { chart: { symbol: CODE, period: "1m" }, bars: { history: 5, current: { o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 1_000 }, asOfClock: "09:30:10" } });
      await openMarket(page, false);
      const chart = cell(page).locator("[data-bar-count]");
      await expect(chart).toHaveAttribute("data-bar-count", "6");
      await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
      sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 70_900, "09:30:05", 50));
      sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_500, "09:30:40", 3));
      await expect(chart).toHaveAttribute("data-last-close", "71500");
      await expect(chart).toHaveAttribute("data-last-volume", "1003");
      sendTo(kiwoom, KEY_ONE.appKey, timedTrade(CODE, 71_600, "09:31:05", 4));
      await expect(chart).toHaveAttribute("data-last-bar-t", String(kstMs("09:31:00") / 1000));
      expect(served.length).toBeGreaterThan(0);
    });

    test("응답이 끊긴 주문은 결과 확인 중이 되고 대조에서 주문번호가 나오면 저절로 주문됨으로 확정된다", async ({ page, context, scenario, kiwoom }) => {
      answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? "reset" : undefined));
      await showDirectMeta(context);
      await openOrders(page, scenario, kiwoom);
      await cellAt(page, "buy", BASE).dblclick();
      const rows = page.getByTestId("unresolved-order-row");
      await expect(rows.getByTestId("unresolved-checking")).toHaveText("결과 확인 중");
      answering(kiwoom, (request) => (request.apiId === "kt10000" ? LOST : request.apiId === "ka10075" ? { body: OPEN_PAGE([OPEN_ROW("0000555", 10, 10, "1", nowTm())]) } : undefined));
      await expect(rows.getByTestId("unresolved-result")).toHaveText("주문됨 · 0000555", { timeout: 20_000 });
      expect(count(kiwoom, "kt10000")).toBe(1);
    });

    test("한투 계좌는 금고 키 목록으로 모아보기에 안내 줄로 나오고 게이트웨이로 값을 읽지 않는다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      await context.addInitScript((ref) => localStorage.setItem("tikk.sunset.appOnlyOrders", JSON.stringify([ref])), `kis:${KIS_ACCOUNT}`);
      kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
      withPortfolioWindow(scenario);
      await openMarket(page, false);
      await storeVaultKey(page, KIS_KEY);
      await activateWindow(page, "계좌 모아보기");
      const rows = page.getByTestId("portfolio-account");
      await expect(rows.filter({ hasText: "주계좌" }).getByTestId("portfolio-connection")).toHaveText("연결됨");
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: "한투 보조" }).getByTestId("portfolio-app-only")).toHaveText(APP_ONLY);
      await expect(page.getByTestId("portfolio-window").getByRole("alert")).toHaveCount(0);
    });

    test("발급이 막히면 IP 카드가 뜨고 확인한 뒤 다시 연결하면 직결로 돌아온다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" }));
      kiwoom.tokenBody = () => IP_REJECTED;
      marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
      await openMarket(page, true);
      const chip = page.getByTestId("direct-ip-chip");
      await expect(chip).toHaveText("이 PC에서는 직접 연결할 수 없습니다");
      await chip.click();
      const card = page.getByTestId("direct-ip-card");
      await card.getByRole("button", { name: "IP 확인" }).click();
      await expect(card).toContainText("203.0.113.7");
      kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
      await card.getByRole("button", { name: "다시 연결" }).click();
      await expect(card).toHaveCount(0);
      await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
      sendTo(kiwoom, KEY_ONE.appKey, bookFrame(CODE, 70_000));
      await expect(page.getByTestId("book-total-ask")).toHaveText("5,100");
    });

    test("같은 키를 다른 탭에서 열어도 토큰 발급은 한 번이다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
      await openMarket(page, true);
      await expect.poll(() => kiwoom.tokenRequests.length).toBe(1);
      const other = await context.newPage();
      await other.setViewportSize({ width: 1440, height: 900 });
      await other.goto("/");
      await expect(cell(other)).toHaveAttribute("aria-busy", "false");
      await fixedWait(other, 1_500, "두 번째 탭이 키 주인을 다시 묻지 않는지 보려고 잠시 둔다");
      expect(kiwoom.tokenRequests).toHaveLength(1);
      expect(kiwoom.liveSockets().filter((socket) => socket.trnm("LOGIN").length > 0)).toHaveLength(1);
    });

    test("직결 화면 전체의 글에는 증권사 코드나 점검·장애 표현이 없고 모아보기는 이름표 말고 증권사 이름도 없다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
      withPortfolioWindow(scenario);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      cdp.on("Runtime.consoleAPICalled", (p) => console.log("[CDP_CON]", p.type, p.args.map((a) => a.value ?? a.description).join(" ")));
      cdp.on("Runtime.exceptionThrown", (p) => console.log("[CDP_EXC]", JSON.stringify(p.exceptionDetails)));
      page.on("console", (m) => console.log("[CONSOLE]", m.type(), m.text()));
      await openMarket(page, false);
      await activateWindow(page, "계좌 모아보기");
      await expect(page.getByTestId("portfolio-account").first()).toBeVisible();
      expect(await page.locator("body").innerText()).not.toMatch(FORBIDDEN);
      const names = await page.getByTestId("portfolio-window").evaluate((root) => {
        const copy = root.cloneNode(true) as HTMLElement;
        copy.querySelectorAll(".pf-name").forEach((node) => node.remove());
        return copy.textContent ?? "";
      });
      expect(names).not.toMatch(BROKER_NAMES);
      expect(names).not.toMatch(FORBIDDEN);
    });

    test("직결 마법사는 게이트웨이 요청 0건으로 키를 엔진에서 확인하고, G4 꼴에서도 주문 창이 바로 열린다", async ({ page, context, scenario, kiwoom }) => {
      await showDirectMeta(context);
      kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };
      await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, undefined, false);
      await activateWindow(page, "호가주문");
      const gate = page.getByTestId("key-gate");
      await expect(gate).toBeVisible();
      await gate.getByRole("button", { name: "키 연결하기" }).click();

      const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
      await expect(wizard).toBeVisible();
      await wizard.getByRole("button", { name: /^키움증권/ }).click();
      await wizard.getByRole("button", { name: "다음" }).click();
      await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
      await wizard.getByRole("button", { name: "다음" }).click();

      const frame = await waitVaultFrame(wizard, "keys");
      await frame.getByRole("textbox", { name: "키 이름" }).fill(KEY_ONE.label);
      await frame.getByRole("textbox", { name: "앱키" }).fill(KEY_ONE.appKey);
      await frame.getByLabel("시크릿").fill(KEY_ONE.appSecret);
      await clickVaultButton(wizard, "keys", "키 저장");
      await expect(wizard.getByRole("button", { name: "다음" })).toBeEnabled();
      await wizard.getByRole("button", { name: "다음" }).click();

      await expect(wizard.getByRole("button", { name: "완료" })).toBeVisible();
      expect(await wizard.innerText()).not.toContain("게이트웨이");
      await wizard.getByRole("button", { name: "완료" }).click();
      await expect(wizard).toHaveCount(0);

      await expect(page.getByTestId("key-gate")).toHaveCount(0);
      await expect(win(page)).toBeVisible();
      await expect(win(page)).toContainText(`****-**${userTail(ACCOUNT)}`);
    });
  });
}

suite(true);
suite(false);
