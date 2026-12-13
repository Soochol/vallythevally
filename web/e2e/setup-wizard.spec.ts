import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { KiwoomKeyInput } from "../src/api/generated/KiwoomKeyInput";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import type { PublicIpCheck } from "../src/api/generated/PublicIpCheck";
import type { RegisteredIpInput } from "../src/api/generated/RegisteredIpInput";
import { cell, expect, test, type Scenario } from "./harness";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { openPhoneMoreItem } from "./phone";
import { openSystemSettings } from "./system-menu";

const SCREENS = path.resolve("../target/ux-screens");
const FAKE_KEY: KiwoomKeyInput = { appKey: "FAKEAPPKEYabcdefgh7Z2D", appSecret: "FAKESECRETvalue0123456789xyz" };

const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "키움 키가 없습니다. 저장만 하고 키움에는 아무것도 보내지 않습니다", realtimeRegistered: null, symbolCount: null };
const DISCONNECTED: KiwoomLinkStatus = { ...NO_KEY, keySource: "file", appKeyTail: "7Z2D", state: "disconnected", message: "키가 저장돼 있습니다. 연결하지 않았습니다" };

const route = (method: string, pathname: string) => (url: URL, request: { method(): string }) => url.pathname === pathname && request.method() === method;
const callsTo = (scenario: Scenario, method: string, pathname: string) => scenario.requests.filter((r) => r.method() === method && new URL(r.url()).pathname === pathname);
const wizard = (page: Page) => page.getByRole("dialog", { name: "처음 설정", exact: true });
const steps = (page: Page) => wizard(page).getByRole("list", { name: "설정 단계" });
const current = (page: Page) => steps(page).locator("[aria-current=step]");

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

async function openWizard(page: Page, width: number) {
  if (width < 768) {
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await page.getByTestId("kiwoom-wizard-callout").getByRole("button", { name: "키 등록 마법사 열기" }).click();
  } else {
    await page.getByTestId("account-menu-button").click();
    await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
  }
  await expect(wizard(page)).toBeVisible();
}

function answerKiwoom(scenario: Scenario) {
  scenario.on(route("PUT", "/api/system/kiwoom/key"), () => {
    scenario.live.link(DISCONNECTED);
    return { body: DISCONNECTED };
  });
  scenario.on(route("POST", "/api/system/kiwoom/ip-check"), () => ({ body: { ip: "203.0.113.7", checkedAt: Math.floor(scenario.now / 1000) } satisfies PublicIpCheck }));
  scenario.on(route("PUT", "/api/system/kiwoom/registered-ip"), (request) => {
    const input: RegisteredIpInput = request.postDataJSON();
    const next = { ...scenario.live.kiwoomLink, registeredIp: { ip: input.ip, at: Math.floor(scenario.now / 1000) } };
    scenario.live.link(next);
    return { body: next };
  });
  scenario.on(route("POST", "/api/system/kiwoom/connect"), () => {
    scenario.live.link(CONNECTED_KIWOOM);
    return { body: CONNECTED_KIWOOM };
  });
}

for (const viewport of [{ name: "1440×900", width: 1440, height: 900, tag: "desktop" }, { name: "390×844", width: 390, height: 844, tag: "phone" }]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("준비·IP 등록부터 열리고, IP 확인 → 키 저장 → 연결 테스트로 이어져 완료된다. 키 저장 뒤 화면은 연결 요청을 따로 보내지 않는다", async ({ page, scenario }) => {
      scenario.live.kiwoomLink = NO_KEY;
      answerKiwoom(scenario);

      await page.goto("/");
      await openWizard(page, viewport.width);
      await expect(current(page)).toContainText("1. 준비·IP 등록");
      await expect(steps(page).getByRole("listitem")).toHaveCount(3);
      await expect(wizard(page)).toContainText("이 PC에서 바로 쓰는 설정입니다.");
      await expect(wizard(page).getByRole("button", { name: "이전" })).toHaveCount(0);
      await expect(wizard(page).getByRole("button", { name: "다음" })).toBeDisabled();
      await wizard(page).getByRole("button", { name: "내 공인 IP 확인" }).click();
      await expect(wizard(page)).toContainText("203.0.113.7");
      await wizard(page).getByLabel("포털에 지금 공인 IP를 등록했습니다").check();
      await expect(wizard(page).getByLabel("반복 발급 잠금이 풀렸는지 확인했습니다")).toHaveCount(0);
      await expect(wizard(page).getByRole("button", { name: "다음" })).toBeEnabled();
      expect(callsTo(scenario, "PUT", "/api/system/kiwoom/registered-ip").map((r) => r.postDataJSON())).toEqual([{ ip: "203.0.113.7" }]);
      await shot(page, `setup-wizard-${viewport.tag}-1-prepare.png`);
      await wizard(page).getByRole("button", { name: "다음" }).click();

      await expect(current(page)).toContainText("2. 키 입력");
      await expect(wizard(page).getByRole("button", { name: "다음" })).toHaveCount(0);
      await expect(wizard(page)).toContainText("저장하면 바로 연결합니다. 포털에 지금 공인 IP를 먼저 등록하세요");
      await shot(page, `setup-wizard-${viewport.tag}-2-paste.png`);
      await page.getByLabel("앱키", { exact: true }).fill(FAKE_KEY.appKey);
      await page.getByLabel("시크릿", { exact: true }).fill(FAKE_KEY.appSecret);
      await wizard(page).getByRole("button", { name: "저장" }).click();
      await expect(current(page)).toContainText("3. 연결 테스트");
      expect(callsTo(scenario, "PUT", "/api/system/kiwoom/key").map((r) => r.postDataJSON())).toEqual([FAKE_KEY]);

      scenario.live.link({ ...CONNECTED_KIWOOM, state: "connecting", step: "token", realtimeRegistered: null, symbolCount: null });
      await expect(wizard(page).getByRole("heading", { name: "연결 중" })).toBeVisible();
      await expect(wizard(page).getByRole("list", { name: "연결 단계" })).toBeVisible();
      await expect(current(page)).toContainText("3. 연결 테스트");
      await shot(page, `setup-wizard-${viewport.tag}-3-connect.png`);
      scenario.live.link(CONNECTED_KIWOOM);
      await expect(wizard(page)).toContainText("다음부터는 서버를 켜면 자동으로 연결합니다");
      expect(callsTo(scenario, "POST", "/api/system/kiwoom/connect")).toHaveLength(0);
      await shot(page, `setup-wizard-${viewport.tag}-4-done.png`);
      await wizard(page).getByRole("button", { name: "차트 보기" }).click();
      await expect(wizard(page)).toHaveCount(0);
      if (viewport.width < 768) await expect(page.locator("[data-phone-pane='me']")).toBeVisible();
      else await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    });

    test("연결 테스트에서 8050·키 오류·네트워크 실패별로 복구 카드가 갈린다", async ({ page, scenario }) => {
      scenario.live.kiwoomLink = NO_KEY;
      answerKiwoom(scenario);
      await page.goto("/");
      await openWizard(page, viewport.width);
      await wizard(page).getByRole("button", { name: "내 공인 IP 확인" }).click();
      await wizard(page).getByLabel("포털에 지금 공인 IP를 등록했습니다").check();
      await wizard(page).getByRole("button", { name: "다음" }).click();
      await page.getByLabel("앱키", { exact: true }).fill(FAKE_KEY.appKey);
      await page.getByLabel("시크릿", { exact: true }).fill(FAKE_KEY.appSecret);
      await wizard(page).getByRole("button", { name: "저장" }).click();
      await expect(current(page)).toContainText("3. 연결 테스트");

      scenario.live.link({ ...DISCONNECTED, state: "failed", problem: "authBlocked8050", message: "지정단말기 인증 거절(8050)", retryAt: null, needsAcknowledgement: true, registeredIp: { ip: "203.0.113.7", at: 1 } });
      await expect(wizard(page).getByRole("heading", { name: "증권사가 이 IP를 거절했습니다" })).toBeVisible();
      const retry = wizard(page).getByRole("button", { name: "다시 연결" });
      await expect(retry).toBeDisabled();
      await wizard(page).getByLabel("포털에 이 IP를 등록했습니다").check();
      await wizard(page).getByLabel("반복 발급 잠금이 풀렸는지 확인했습니다").check();
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(wizard(page).getByRole("button", { name: "차트 보기" })).toBeVisible();
      expect(callsTo(scenario, "POST", "/api/system/kiwoom/connect").map((r) => r.postDataJSON())).toEqual([{ acknowledged: true }]);

      scenario.live.link({ ...DISCONNECTED, state: "failed", problem: "keyNeedsCheck", message: "앱키 오류", retryAt: null });
      await expect(wizard(page).getByRole("heading", { name: "증권사가 앱키·시크릿을 받지 않았습니다" })).toBeVisible();
      await wizard(page).getByRole("button", { name: "키 다시 넣기" }).click();
      await expect(current(page)).toContainText("2. 키 입력");

      scenario.live.link({ ...DISCONNECTED, state: "failed", problem: "network", message: "키움 서버에 닿지 못했습니다", retryAt: null });
      await wizard(page).getByRole("button", { name: "다음" }).click();
      await expect(wizard(page).getByRole("heading", { name: "증권사가 지금 응답하지 않습니다" })).toBeVisible();
      await wizard(page).getByRole("button", { name: "다시 시도" }).click();
      await expect(wizard(page).getByRole("button", { name: "차트 보기" })).toBeVisible();
    });

    test("나중에 하기로 닫으면 연결 전 안내 카드가 이어 받고, 다시 열면 확인한 사실에서 다음 단계로 재개한다", async ({ page, scenario }) => {
      scenario.live.kiwoomLink = NO_KEY;
      answerKiwoom(scenario);
      await page.goto(viewport.width < 768 ? "/?screen=stock&code=005930" : "/");
      if (viewport.width < 768) {
        await page.getByRole("button", { name: "뒤로", exact: true }).click();
        await openWizard(page, viewport.width);
      } else {
        await openWizard(page, viewport.width);
      }
      await wizard(page).getByLabel("포털에 지금 공인 IP를 등록했습니다").check();
      await wizard(page).getByRole("button", { name: "나중에 하기" }).click();
      await expect(wizard(page)).toHaveCount(0);
      if (viewport.width >= 768) {
        await expect(cell(page).getByRole("region", { name: "시세 연결 안내" }).getByRole("heading", { name: "시세 키를 넣으면 시세가 보입니다" })).toBeVisible();
      }
      expect(callsTo(scenario, "PUT", "/api/system/kiwoom/key")).toHaveLength(0);

      if (viewport.width < 768) {
        await openPhoneMoreItem(page, "증권사 · 계좌");
      } else {
        await openSystemSettings(page);
      }
      const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
      await expect(dialog).toBeVisible();
      if ((await dialog.getByTestId("kiwoom-wizard-callout").count()) === 0) await dialog.getByRole("tab", { name: /^증권사 · 계좌/ }).click();
      await expect(dialog.getByTestId("kiwoom-wizard-callout")).toContainText("키 등록을 2단계에서 멈췄습니다");
      await dialog.getByRole("button", { name: "이어서 하기" }).click();
      await expect(wizard(page)).toBeVisible();
      await expect(current(page)).toContainText("2. 키 입력");
    });

    test("마법사가 열려 있는 동안 차트 단축키는 일하지 않는다", async ({ page, scenario }) => {
      scenario.live.kiwoomLink = NO_KEY;
      await page.goto("/");
      await openWizard(page, viewport.width);
      await wizard(page).getByRole("heading", { name: "처음 설정" }).click();
      await page.keyboard.press("/");
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(wizard(page)).toBeVisible();
    });

    test("마법사 단계와 단추가 화면 안에 들어온다", async ({ page, scenario }) => {
      scenario.live.kiwoomLink = NO_KEY;
      await page.goto("/");
      await openWizard(page, viewport.width);
      await expect(current(page)).toContainText("1. 준비·IP 등록");
      const box = await steps(page).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      for (const name of ["나중에 하기", "다음"]) {
        const button = await wizard(page).getByRole("button", { name }).boundingBox();
        expect(button!.x + button!.width).toBeLessThanOrEqual(viewport.width);
      }
    });
  });
}

test.describe("로컬 전용", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("로컬 전용에서는 동기화 표시도 마법사도 자동으로 열리지 않는다", async ({ page }) => {
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.getByRole("status", { name: /^계정 동기화:/ })).toHaveCount(0);
    await expect(wizard(page)).toHaveCount(0);
  });
});
