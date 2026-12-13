import type { Page } from "@playwright/test";
import type { KiwoomKeyInput } from "../src/api/generated/KiwoomKeyInput";
import type { KiwoomLinkStatus } from "../src/api/generated/KiwoomLinkStatus";
import type { PublicIpCheck } from "../src/api/generated/PublicIpCheck";
import type { RegisteredIpInput } from "../src/api/generated/RegisteredIpInput";
import { cell, expect, test, type Scenario } from "./harness";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";

const FAKE_KEY: KiwoomKeyInput = { appKey: "FAKEAPPKEYabcdefgh7Z2D", appSecret: "FAKESECRETvalue0123456789xyz" };
const MAX_PRESSES = 5;

const NO_KEY: KiwoomLinkStatus = { ...CONNECTED_KIWOOM, keySource: "none", appKeyTail: null, state: "noKey", message: "키움 키가 없습니다. 저장만 하고 키움에는 아무것도 보내지 않습니다", realtimeRegistered: null, symbolCount: null };
const DISCONNECTED: KiwoomLinkStatus = { ...NO_KEY, keySource: "file", appKeyTail: "7Z2D", state: "disconnected", message: "키가 저장돼 있습니다. 연결하지 않았습니다" };

const route = (method: string, pathname: string) => (url: URL, request: { method(): string }) => url.pathname === pathname && request.method() === method;
const callsTo = (scenario: Scenario, method: string, pathname: string) => scenario.requests.filter((r) => r.method() === method && new URL(r.url()).pathname === pathname);
const wizard = (page: Page) => page.getByRole("dialog", { name: "처음 설정", exact: true });
const steps = (page: Page) => wizard(page).getByRole("list", { name: "설정 단계" });
const current = (page: Page) => steps(page).locator("[aria-current=step]");
const wizardPrimaries = (page: Page) => wizard(page).locator(".btn-primary");

async function openWizard(page: Page) {
  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" }).click();
  await expect(wizard(page)).toBeVisible();
}

async function countPresses(page: Page) {
  await page.addInitScript(() => {
    const counter = window as unknown as { __presses: number };
    counter.__presses = 0;
    document.addEventListener("click", (event) => { if (event.isTrusted) counter.__presses++; }, true);
  });
  return {
    reset: () => page.evaluate(() => { (window as unknown as { __presses: number }).__presses = 0; }),
    read: () => page.evaluate(() => (window as unknown as { __presses: number }).__presses),
  };
}

async function recordPrimariesPerFrame(page: Page) {
  await page.addInitScript(() => {
    const record = window as unknown as { __mostPrimaries: number };
    record.__mostPrimaries = 0;
    const sample = () => {
      const dialog = document.querySelector('[role="dialog"][aria-labelledby="setup-wizard-title"]');
      if (dialog) record.__mostPrimaries = Math.max(record.__mostPrimaries, dialog.querySelectorAll(".btn-primary").length);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  return () => page.evaluate(() => (window as unknown as { __mostPrimaries: number }).__mostPrimaries);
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
}

async function finishPrepare(page: Page) {
  await wizard(page).getByRole("button", { name: "내 공인 IP 확인" }).click();
  await wizard(page).getByLabel("포털에 지금 공인 IP를 등록했습니다").check();
  await wizard(page).getByRole("button", { name: "다음" }).click();
}

test.describe("처음 설정 마법사", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("새 사용자가 마법사를 열어 키를 넣고 차트를 보기까지 마법사 안 누름이 다섯 이하다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = NO_KEY;
    answerKiwoom(scenario);
    const presses = await countPresses(page);

    await page.goto("/");
    await openWizard(page);
    await presses.reset();
    await expect(current(page)).toContainText("1. 준비·IP 등록");
    await finishPrepare(page);
    await expect(current(page)).toContainText("2. 키 입력");
    await page.getByLabel("앱키", { exact: true }).fill(FAKE_KEY.appKey);
    await page.getByLabel("시크릿", { exact: true }).fill(FAKE_KEY.appSecret);
    await wizard(page).getByRole("button", { name: "저장" }).click();
    await expect(current(page)).toContainText("3. 연결 테스트");
    expect(callsTo(scenario, "PUT", "/api/system/kiwoom/key").map((r) => r.postDataJSON())).toEqual([FAKE_KEY]);
    scenario.live.link(CONNECTED_KIWOOM);
    await expect(wizard(page).getByRole("button", { name: "차트 보기" })).toBeVisible();
    await wizard(page).getByRole("button", { name: "차트 보기" }).click();
    await expect(wizard(page)).toHaveCount(0);
    await expect(cell(page)).toBeVisible();
    expect(await presses.read()).toBeLessThanOrEqual(MAX_PRESSES);
  });

  test("마법사의 준비·IP 등록·키 입력·연결 테스트 화면마다 주요 버튼이 하나뿐이다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = NO_KEY;
    answerKiwoom(scenario);
    await page.goto("/");
    await openWizard(page);
    await expect(current(page)).toContainText("1. 준비·IP 등록");
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "다음" })).toHaveClass(/btn-primary/);

    await finishPrepare(page);
    await expect(current(page)).toContainText("2. 키 입력");
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "저장" })).toHaveClass(/btn-primary/);

    await page.getByLabel("앱키", { exact: true }).fill(FAKE_KEY.appKey);
    await page.getByLabel("시크릿", { exact: true }).fill(FAKE_KEY.appSecret);
    await wizard(page).getByRole("button", { name: "저장" }).click();
    await expect(current(page)).toContainText("3. 연결 테스트");
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "키움에 연결" })).toHaveClass(/btn-primary/);

    scenario.live.link(CONNECTED_KIWOOM);
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "차트 보기" })).toHaveClass(/btn-primary/);
  });

  test("저장한 키를 바꾸는 동안에도 키 입력 화면의 주요 버튼은 하나뿐이다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = NO_KEY;
    answerKiwoom(scenario);
    const mostPrimaries = await recordPrimariesPerFrame(page);
    await page.goto("/");
    await openWizard(page);
    await finishPrepare(page);
    await page.getByLabel("앱키", { exact: true }).fill(FAKE_KEY.appKey);
    await page.getByLabel("시크릿", { exact: true }).fill(FAKE_KEY.appSecret);
    await wizard(page).getByRole("button", { name: "저장" }).click();
    await expect(current(page)).toContainText("3. 연결 테스트");
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "키움에 연결" })).toHaveClass(/btn-primary/);

    await wizard(page).getByRole("button", { name: "이전" }).click();
    await expect(current(page)).toContainText("2. 키 입력");
    await expect(wizardPrimaries(page)).toHaveCount(1);
    await expect(wizard(page).getByRole("button", { name: "다음" })).toHaveClass(/btn-primary/);

    await wizard(page).getByRole("button", { name: "바꾸기" }).click();
    await expect(wizard(page).getByRole("button", { name: "저장" })).toHaveClass(/btn-primary/);
    await expect(wizardPrimaries(page)).toHaveCount(1);

    await wizard(page).getByRole("button", { name: "취소" }).click();
    await expect(wizard(page).getByRole("button", { name: "다음" })).toHaveClass(/btn-primary/);
    await expect(wizardPrimaries(page)).toHaveCount(1);
    expect(await mostPrimaries()).toBe(1);
  });

  test("마법사 카드는 화면 가운데 560px이다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = NO_KEY;
    await page.goto("/");
    await openWizard(page);
    const box = (await steps(page).locator("xpath=..").boundingBox())!;
    expect(Math.round(box.width)).toBe(560);
    expect(Math.round(box.x + box.width / 2)).toBe(720);
  });

  test("Esc로 마법사가 닫힌다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = NO_KEY;
    await page.goto("/");
    await openWizard(page);
    await page.keyboard.press("Escape");
    await expect(wizard(page)).toHaveCount(0);
  });
});
