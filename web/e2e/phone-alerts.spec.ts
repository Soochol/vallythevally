import type { Screen } from "../src/api/generated/Screen";
import type { ScreenerLive } from "../src/api/generated/ScreenerLive";
import { readyStatus, resultRows, screenerScenario } from "./fixtures/screener";
import { expect, pollSaved, test } from "./harness";
import {
  emulateSafeArea,
  expectInputsReadable,
  expectNoHorizontalScroll,
  expectSafeAreaRespected,
  expectTextSizes,
  expectTouchTargets,
  openPhoneMoreItem,
  PHONE,
  PHONE_LANDSCAPE,
} from "./phone";

const LIVE_SCREEN: Screen = {
  id: "phone-live-alert",
  name: "급등 돌파 감시",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 }],
};

const SECOND_SCREEN: Screen = {
  id: "phone-second-alert",
  name: "눌림목 반등 감시",
  markets: ["kospi"],
  exclude: [],
  conditions: [
    { kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 },
    { kind: "new_high", period: "D", recentBars: 3, field: "high", n: 10 },
  ],
};

const kstSec = (isoKst: string) => Math.floor(Date.parse(`${isoKst}+09:00`) / 1_000);
const kstMs = (isoKst: string) => Date.parse(`${isoKst}+09:00`);

test.describe("모바일 알림 탭 (세로)", () => {
  test.use(PHONE);

  test("빈 알림 탭은 EmptyState(none)와 실시간 아님 중립 문구를 보이고 권한을 저절로 묻지 않는다", async ({
    page,
    scenario,
  }) => {
    await page.addInitScript(() => {
      let count = 0;
      let perm: NotificationPermission = "default";
      Object.defineProperty(window, "__notifRequestCount", {
        configurable: true,
        get: () => count,
      });
      class SpyNotification {
        static get permission(): NotificationPermission {
          return perm;
        }
        static async requestPermission(): Promise<NotificationPermission> {
          count += 1;
          perm = "granted";
          return perm;
        }
      }
      Object.defineProperty(window, "Notification", {
        configurable: true,
        writable: true,
        value: SpyNotification,
      });
    });

    scenario.live.status({
      realtime: "notConnected",
      since: kstSec("2026-11-09T10:00:00"),
      backfilling: false,
    });

    await page.goto("/?tab=alerts");
    await emulateSafeArea(page);

    const pane = page.locator("[data-phone-pane='alerts']");
    await expect(pane).toBeVisible();
    await expect(pane.locator(".ui-state[data-kind='none']")).toBeVisible();
    await expect(pane).toContainText("받은 알림이 없습니다");
    await expect(pane.locator(".phone-shell-header")).toContainText("실시간 아님");

    const paneText = await pane.innerText();
    expect(paneText).not.toMatch(/키움|한투|한국투자증권|kiwoom|kis|점검|장애/i);

    await expectTouchTargets(page);
    await expectSafeAreaRespected(page, pane);
    await expectNoHorizontalScroll(page);
    await expectTextSizes(page);

    await pane.getByRole("tab", { name: /내 규칙/ }).click();
    await pane.getByRole("tab", { name: /받은 알림/ }).click();

    const askCount = await page.evaluate(() => {
      const value: unknown = Object.getOwnPropertyDescriptor(window, "__notifRequestCount")?.get?.();
      return typeof value === "number" ? value : -1;
    });
    expect(askCount).toBe(0);
  });

  test("내 규칙에서 조건식 알림 토글·브라우저 알림 권한 요청·조용한 시간이 동작하고 새로고침 뒤에도 유지된다", async ({
    page,
    scenario,
  }) => {
    await page.addInitScript(() => {
      let count = 0;
      let perm: NotificationPermission = "default";
      Object.defineProperty(window, "__notifRequestCount", {
        configurable: true,
        get: () => count,
      });
      class SpyNotification {
        static get permission(): NotificationPermission {
          return perm;
        }
        static async requestPermission(): Promise<NotificationPermission> {
          count += 1;
          perm = "granted";
          return perm;
        }
      }
      Object.defineProperty(window, "Notification", {
        configurable: true,
        writable: true,
        value: SpyNotification,
      });
    });

    scenario.documents.saveScreens({ screens: [LIVE_SCREEN, SECOND_SCREEN], revision: 1 });

    await page.goto("/?tab=alerts&section=rules");
    const pane = page.locator("[data-phone-pane='alerts']");
    await expect(pane).toBeVisible();
    await expect(pane).toContainText("급등 돌파 감시");
    await expect(pane).toContainText("눌림목 반등 감시");

    const screenToggle = pane.getByRole("switch", { name: "급등 돌파 감시 알림" });
    await expect(screenToggle).toHaveAttribute("aria-checked", "true");
    await screenToggle.click();
    await expect(screenToggle).toHaveAttribute("aria-checked", "false");

    const beforeAsk = await page.evaluate(() => {
      const value: unknown = Object.getOwnPropertyDescriptor(window, "__notifRequestCount")?.get?.();
      return typeof value === "number" ? value : -1;
    });
    expect(beforeAsk).toBe(0);

    const browserToggle = pane.getByRole("switch", { name: "브라우저 알림" });
    await browserToggle.click();
    await expect(browserToggle).toHaveAttribute("aria-checked", "true");

    const afterAsk = await page.evaluate(() => {
      const value: unknown = Object.getOwnPropertyDescriptor(window, "__notifRequestCount")?.get?.();
      return typeof value === "number" ? value : -1;
    });
    expect(afterAsk).toBe(1);

    const quietToggle = pane.getByRole("switch", { name: "조용한 시간" });
    await quietToggle.click();
    await expect(quietToggle).toHaveAttribute("aria-checked", "true");

    const startInput = pane.getByLabel("조용한 시간 시작");
    const endInput = pane.getByLabel("조용한 시간 끝");
    await startInput.fill("21:30");
    await endInput.fill("07:30");

    await expectInputsReadable(page, 16);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await page.reload();
    await expect(pane).toBeVisible();
    await expect(pane.getByRole("switch", { name: "급등 돌파 감시 알림" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(pane.getByRole("switch", { name: "조용한 시간" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(pane.getByLabel("조용한 시간 시작")).toHaveValue("21:30");
    await expect(pane.getByLabel("조용한 시간 끝")).toHaveValue("07:30");
  });
});

test.describe("모바일 알림 탭 실시간 진입 흐름", () => {
  test.use({ ...PHONE, clockStart: "20261109100000" });

  test("합성 스크리너 신규 진입이 알림 점과 카드를 채우고 종목 열기로 종목 허브로 이동한다", async ({
    page,
    scenario,
  }) => {
    const screener = screenerScenario(scenario);
    screener.showStatus(readyStatus());
    scenario.documents.saveScreens({ screens: [LIVE_SCREEN], revision: 1 });

    const requests: number[] = [];
    const firstResult = resultRows([
      ["110030", "가상분할", "당일"],
      ["110040", "가상정지", "당일"],
    ]);
    const secondResult = resultRows([
      ["110030", "가상분할", "당일"],
      ["110040", "가상정지", "당일"],
      ["110050", "가상관리", "당일"],
    ]);

    scenario.on("/api/screener/live", () => {
      requests.push(requests.length + 1);
      if (requests.length === 1) {
        return {
          body: {
            token: "0000000000000001.000000000000000a",
            cadence: "snapshot",
            nextCheckAt: kstSec("2026-11-09T10:00:31"),
            result: firstResult,
          } satisfies ScreenerLive,
        };
      }
      return {
        body: {
          token: "0000000000000002.000000000000000b",
          cadence: "snapshot",
          nextCheckAt: kstSec("2026-11-09T10:01:01"),
          result: secondResult,
        } satisfies ScreenerLive,
      };
    });

    await page.clock.install({ time: kstMs("2026-11-09T10:00:00") });
    await page.goto("/?tab=alerts");
    await expect(page.locator("[data-phone-pane='alerts']")).toBeVisible();

    await openPhoneMoreItem(page, "스크리너");
    const screenerAside = page.locator("aside[aria-label='스크리너']");
    await expect(screenerAside).toBeVisible();
    const runBtn = screenerAside.getByRole("button", { name: "실행", exact: true });
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    await pollSaved(() => requests.length).toBe(1);

    await page.clock.fastForward(32_000);
    await pollSaved(() => requests.length).toBe(2);

    const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
    await expect(tabs.locator("[data-phone-tab='alerts'] [data-unread-dot='true']")).toHaveCount(1);

    await tabs.locator("[data-phone-tab='alerts']").click();
    const alertsPane = page.locator("[data-phone-pane='alerts']");
    await expect(alertsPane).toBeVisible();

    const card = alertsPane.locator("[data-alert-card]").first();
    await expect(card).toBeVisible();
    await expect(card).toContainText("가상관리");
    await expect(card).toContainText("급등 돌파 감시");
    await expect(card.locator(".phone-alert-time")).toHaveText(/^10:0[01]:\d{2}$/);

    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await card.getByRole("button", { name: "종목 열기" }).click();
    await expect(page).toHaveURL(/screen=stock/);
    await expect(page).toHaveURL(/code=110050/);

    await page.goBack();
    await expect(alertsPane).toBeVisible();
    await expect(alertsPane.locator("[data-alert-card]").first()).toHaveAttribute("data-alert-unread", "false");
    await expect(tabs.locator("[data-phone-tab='alerts'] [data-unread-dot='false']")).toHaveCount(1);
  });
});

test.describe("모바일 알림 탭 가로 화면과 성능 예산", () => {
  test.use({ ...PHONE_LANDSCAPE, clockStart: "20261109100000" });

  test("60건 이력을 가로 844×390에서 가상 스크롤 30줄·요소 1500개·구독 0 예산 안으로 그린다", async ({
    page,
    scenario,
  }) => {
    const baseMs = kstMs("2026-11-09T10:00:00");
    await page.clock.install({ time: baseMs });
    await page.addInitScript((seedBaseMs: number) => {
      const seeded = Array.from({ length: 60 }, (_, index) => ({
        id: `land-seed-${index}`,
        symbol: `11${String(index).padStart(4, "0")}`,
        symbolName: `예산종목${index}`,
        changeRate: index % 2 === 0 ? 2.4 : -1.1,
        close: 25_000 + index * 100,
        triggeredAtMs: seedBaseMs - index * 5_000,
        read: false,
        quiet: false,
        source: { kind: "screener_entry", screenId: "scr-budget", screenName: "예산 조건식" },
        evidence: [],
      }));
      window.localStorage.setItem("vally:phone-alerts-history", JSON.stringify(seeded));
    }, baseMs);

    await page.goto("/?tab=alerts");
    const pane = page.locator("[data-phone-pane='alerts']");
    await expect(pane).toBeVisible();

    const vlist = pane.locator("[data-rendered-rows]");
    await expect(vlist).toBeVisible();
    const metrics = await page.evaluate(() => {
      const list = document.querySelector("[data-phone-pane='alerts'] [data-rendered-rows]");
      return {
        renderedRows: Number(list?.getAttribute("data-rendered-rows") ?? "0"),
        domElements: document.querySelectorAll("*").length,
      };
    });
    expect(metrics.renderedRows).toBeGreaterThan(0);
    expect(metrics.renderedRows).toBeLessThanOrEqual(30);
    expect(metrics.domElements).toBeLessThan(1_500);
    expect(scenario.live.subscriptions()).toEqual([]);
    const marketSubMessages = scenario.live.messages.filter(
      (message) =>
        message.type === "subscribe" ||
        message.type === "subscribe_feed" ||
        (message.type === "watch" && message.symbols.length > 0),
    );
    expect(marketSubMessages).toEqual([]);

    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });
});
