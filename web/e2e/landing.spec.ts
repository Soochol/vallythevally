import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";

const SCREENS = path.resolve("../target/ux-screens");
const HEADINGS = [/하루 수백만 틱/, /틱이 모이면/, /지나간 1초를/, /한 종목에서/, /이제, 당신의 틱을/];
const CAPTION_FIGURES = ["FIG.01", "FIG.02", "FIG.03", "FIG.04", "FIG.05"] as const;
const CLOCK_PATTERN = /^\d{2}:\d{2}:\d{2}\.\d{3}$/;

const landing = (page: Page) => page.getByTestId("landing");
const headerBar = (page: Page) => page.getByRole("banner");
const story = (page: Page) => page.getByRole("region", { name: "스크롤 이야기" });
const pageShortcuts = (page: Page) => page.getByRole("region", { name: "페이지 바로가기" });
const rail = (page: Page) => page.getByRole("list", { name: "장 이동" });
const caption = (page: Page) => story(page).locator(".landing-caption");
const replayClock = (page: Page) => story(page).locator(".landing-clock");
const loginButton = (page: Page) => page.getByRole("button", { name: "로그인", exact: true });
const ctaLoginButton = (page: Page) => page.getByRole("button", { name: "로그인하고 시작하기", exact: true });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });
const serverNote = (page: Page) => page.getByRole("heading", { name: /서버에 가는 것은\s*셋업뿐입니다/ });

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

const scrollTo = (page: Page, viewports: number) => landing(page).evaluate((el, n) => { el.scrollTop = el.clientHeight * n; }, viewports);
const scrollToEnd = (page: Page) => landing(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
}

const horizontalOverflow = (page: Page) => page.evaluate(() => ({ document: document.documentElement.scrollWidth, landing: document.querySelector<HTMLElement>("[data-testid=landing]")!.scrollWidth }));

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("상단 막대에 로그인 단추 하나가 있고 로그인 창은 닫혀 있다. 스크롤하면 장이 1에서 5로 바뀌고 이어서 서버 안내가 나온다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(loginButton(page)).toHaveCount(1);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(story(page)).toHaveAttribute("data-step", "1");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: HEADINGS[0] })).toBeVisible();
    await expect(page.getByText("체결과 호가는 읽기도 전에 지나갑니다. tikk은 그 틱을 하나도 버리지 않고, 읽을 수 있는 모양으로 세웁니다.", { exact: true })).toBeVisible();
    await expect(rail(page).getByRole("button").nth(0)).toHaveAttribute("aria-current", "step");
    await expect(caption(page)).toHaveAttribute("aria-hidden", "true");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[0]);
    await expect(serverNote(page)).not.toBeInViewport();
    await shot(page, "landing-desktop.png");

    for (const [step, viewports] of [[2, 1.2], [3, 2.2], [4, 3.2], [5, 4.2]] as const) {
      await scrollTo(page, viewports);
      await expect(story(page)).toHaveAttribute("data-step", String(step));
      await expect(loginButton(page)).toBeInViewport();
      await expect(page.getByRole("heading", { name: HEADINGS[step - 1]! })).toBeVisible();
      await expect(rail(page).getByRole("button").nth(step - 1)).toHaveAttribute("aria-current", "step");
      await expect(caption(page)).toHaveAttribute("aria-hidden", "true");
      await expect(caption(page)).toContainText(CAPTION_FIGURES[step - 1]!);
      if (step === 3) {
        await expect(replayClock(page)).toHaveText(CLOCK_PATTERN);
        await shot(page, "landing-chapter3-desktop.png");
      }
    }
    const fieldCanvas = story(page).locator("canvas.landing-field");
    await expect(fieldCanvas).toHaveCount(1);
    await expect(fieldCanvas).toHaveAttribute("aria-hidden", "true");
    await expect(fieldCanvas).not.toHaveAttribute("aria-label", /.*/);
    await expect(story(page).locator("canvas.landing-still")).toHaveCount(0);
    await expect(story(page).getByRole("img")).toHaveCount(0);
    await expect(page.locator(".landing-line")).toHaveCount(0);

    await scrollTo(page, 5);
    await scrollToEnd(page);
    await expect(serverNote(page)).toBeInViewport();
    await expect(page.getByText("증권사 키와 토큰, 시세, 스크리너 일봉, 재무자료")).toBeInViewport();
    await expect(loginButton(page)).toBeInViewport();

    await scrollTo(page, 0);
    await expect(story(page)).toHaveAttribute("data-step", "1");
  });

  test("장 이동 막대를 누르면 해당 장으로 스크롤되고 제목과 활성 표시가 바뀐다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(story(page)).toHaveAttribute("data-step", "1");

    const third = rail(page).getByRole("button", { name: "03 복기", exact: true });
    await third.click();
    await expect(story(page)).toHaveAttribute("data-step", "3");
    await expect(page.getByRole("heading", { name: HEADINGS[2] })).toBeVisible();
    await expect(third).toHaveAttribute("aria-current", "step");

    const first = rail(page).getByRole("button", { name: "01 소음", exact: true });
    await first.click();
    await expect(story(page)).toHaveAttribute("data-step", "1");
    await expect(page.getByRole("heading", { name: HEADINGS[0] })).toBeVisible();
    await expect(first).toHaveAttribute("aria-current", "step");
  });

  test("5장 CTA: 로그아웃이면 로그인 창을 열고 개인정보 링크가 서버 안내로 스크롤한다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await scrollTo(page, 4.2);
    await expect(story(page)).toHaveAttribute("data-step", "5");

    await ctaLoginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(ctaLoginButton(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(ctaLoginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(ctaLoginButton(page)).toBeFocused();

    await page.getByRole("link", { name: "서버에 가는 것 보기", exact: true }).click();
    await expect(serverNote(page)).toBeInViewport();
  });

  test("로컬 모드 /home에서는 작업 영역 열기·바로가기·장별 설명·서버 안내가 동작한다", async ({ page }) => {
    await page.goto("/home");
    await expect(landing(page)).toBeVisible();
    await expect(headerBar(page).getByRole("link", { name: "작업 영역 열기", exact: true })).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
    await expect(pageShortcuts(page).getByRole("link")).toHaveCount(5);
    await expect(pageShortcuts(page).getByRole("link", { name: /모으기/ })).toHaveCount(0);

    await scrollTo(page, 2.2);
    await expect(story(page)).toHaveAttribute("data-step", "3");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[2]);
    await expect(replayClock(page)).toHaveText(CLOCK_PATTERN);

    await scrollTo(page, 4.2);
    await expect(story(page)).toHaveAttribute("data-step", "5");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[4]);
    const workspaceLink = story(page).getByRole("link", { name: "작업 영역 열기", exact: true });
    await expect(workspaceLink).toBeVisible();
    await expect(workspaceLink).toHaveAttribute("href", "/");
    await expect(ctaLoginButton(page)).toHaveCount(0);
    await shot(page, "landing-home-desktop.png");

    await page.getByRole("link", { name: "서버에 가는 것 보기", exact: true }).click();
    await expect(serverNote(page)).toBeInViewport();

    const overflow = await horizontalOverflow(page);
    expect(overflow.document).toBeLessThanOrEqual(1440);
    expect(overflow.landing).toBeLessThanOrEqual(1440);
  });

  test("로그인 단추가 창을 열고 Esc로 닫으면 초점이 단추로 돌아온다. 창 밖을 눌러도 닫힌다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(loginDialog(page).getByRole("heading", { name: "로그인", exact: true })).toBeVisible();
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "true");
    await shot(page, "landing-login-desktop.png");

    await page.keyboard.press("Escape");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(loginButton(page)).toBeFocused();

    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await page.mouse.click(300, 600);
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
  });

  test("움직임 줄이기: 고정 구간 없이 다섯 장이 모두 보이고 위에서 아래로 놓인다. 장마다 정지 그림이 붙는다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(story(page)).toHaveCSS("position", "static");
    await expect(story(page)).not.toHaveAttribute("data-step", /.*/);
    await expect(page.locator(".landing-slide")).toHaveCount(5);
    let previousTop = -Infinity;
    for (const name of HEADINGS) {
      const heading = page.getByRole("heading", { name });
      await expect(heading).toBeVisible();
      await expect(heading.locator("xpath=..")).toHaveCSS("opacity", "1");
      const box = await heading.boundingBox();
      expect(box!.y).toBeGreaterThan(previousTop);
      previousTop = box!.y;
    }
    await expect(page.locator(".landing-line")).toHaveCount(0);
    await expect(story(page).locator("canvas.landing-field")).toHaveCount(0);
    const stills = story(page).locator("canvas.landing-still");
    await expect(stills).toHaveCount(5);
    for (let index = 0; index < 5; index++) {
      await expect(stills.nth(index)).toHaveAttribute("aria-hidden", "true");
      await expect(stills.nth(index)).not.toHaveAttribute("aria-label", /.*/);
    }
    await expect(story(page).getByRole("img")).toHaveCount(0);
    await expect(page.getByText("스크롤", { exact: true })).toHaveCount(0);
    await expect(page.locator(".landing-progress")).toHaveCount(0);
    await expect(page.locator(".landing-rail")).toHaveCount(0);
    await expect(page.locator(".landing-caption")).toHaveCount(0);
    await expect(loginButton(page)).toBeVisible();
    await shot(page, "landing-reduced-motion-desktop.png");
    await scrollToEnd(page);
    await expect(serverNote(page)).toBeInViewport();
    await expect(loginButton(page)).toBeInViewport();
  });
});

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("가로 스크롤이 없고 다섯 장 제목과 로그인 단추, 열린 로그인 창의 단추가 화면 폭 안에 들어온다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(page.locator(".landing-rail")).not.toBeVisible();
    await shot(page, "landing-phone.png");

    for (const [step, viewports] of [[1, 0], [2, 1.2], [3, 2.2], [4, 3.2], [5, 4.2]] as const) {
      await scrollTo(page, viewports);
      await expect(story(page)).toHaveAttribute("data-step", String(step));
      const heading = page.getByRole("heading", { name: HEADINGS[step - 1]! });
      await expect(heading).toBeVisible();
      await expectInsideWidth(heading, 390);
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(caption(page)).toBeVisible();
      await expect(caption(page)).toContainText(CAPTION_FIGURES[step - 1]!);
      await expectInsideWidth(caption(page), 390);
      const overflow = await horizontalOverflow(page);
      expect(overflow.document).toBeLessThanOrEqual(390);
      expect(overflow.landing).toBeLessThanOrEqual(390);
    }

    await scrollTo(page, 0);
    await expectInsideWidth(loginButton(page), 390);
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    for (const name of ["Google로 로그인", "네이버 로그인"]) await expectInsideWidth(loginDialog(page).getByRole("button", { name }), 390);
    await expectInsideWidth(loginDialog(page), 390);
    await shot(page, "landing-login-phone.png");

    await page.keyboard.press("Escape");
    await scrollToEnd(page);
    await expect(serverNote(page)).toBeInViewport();
    expect((await horizontalOverflow(page)).landing).toBeLessThanOrEqual(390);
  });

  test("움직임 줄이기도 가로 스크롤이 없다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(story(page)).toHaveCSS("position", "static");
    for (const name of HEADINGS) {
      const heading = page.getByRole("heading", { name });
      await expect(heading).toBeVisible();
      await expectInsideWidth(heading, 390);
    }
    const overflow = await horizontalOverflow(page);
    expect(overflow.document).toBeLessThanOrEqual(390);
    expect(overflow.landing).toBeLessThanOrEqual(390);
    await shot(page, "landing-reduced-motion-phone.png");
  });
});

test("local_only: 랜딩이 없다", async ({ page }) => {
  await page.goto("/?symbol=005930");
  await expect(page.getByRole("region", { name: /^칸 1: / })).toHaveAttribute("aria-busy", "false");
  await expect(landing(page)).toHaveCount(0);
});
