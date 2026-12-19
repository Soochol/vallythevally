import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";

const SCREENS = path.resolve("../target/ux-screens");
const HEADINGS = [
  /하루 수백만 틱/,
  /틱이 모이면/,
  /지나간 1초를/,
  /한 종목에서/,
  /닮은 순간을/,
  /믿기 전에,/,
  /매매가 끝나면/,
  /이제, 당신의 틱을/,
] as const;
const CAPTION_FIGURES = [
  "FIG.01",
  "FIG.02",
  "FIG.03",
  "FIG.04",
  "FIG.05",
  "FIG.06",
  "FIG.07",
  "FIG.08",
] as const;
const FOOTER_COPY = "증권사 키와 주문은 사용자 PC에서 증권사로 바로 갑니다.";
const CLOCK_PATTERN = /^\d{2}:\d{2}:\d{2}\.\d{3}$/;
const RATE_PATTERN = /^\+\d+\.\d%$/;

const landing = (page: Page) => page.getByTestId("landing");
const headerBar = (page: Page) => page.getByRole("banner");
const story = (page: Page) => page.getByRole("region", { name: "스크롤 이야기" });
const pageShortcuts = (page: Page) => page.getByRole("region", { name: "페이지 바로가기" });
const rail = (page: Page) => page.getByRole("list", { name: "장 이동" });
const caption = (page: Page) => story(page).locator(".landing-caption");
const heroTag = (page: Page) => story(page).getByTestId("landing-hero-tag");
const annotations = (page: Page) => story(page).locator(".landing-annotations");
const loginButton = (page: Page) => page.getByRole("button", { name: "로그인", exact: true });
const ctaLoginButton = (page: Page) => page.getByRole("button", { name: "로그인하고 시작하기", exact: true });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });

async function shot(page: Page, name: string, settleFrames = 0) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  if (settleFrames > 0) {
    await page.evaluate(
      (frames) => new Promise<void>((resolve) => {
        let remaining = frames;
        const tick = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
      settleFrames,
    );
  }
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

const scrollToScene = (page: Page, sceneIndex: number, localOffset = 0.2) =>
  landing(page).evaluate(
    (el, { index, offset, count }) => {
      const pin = el.querySelector<HTMLElement>(".landing-pin");
      if (!pin) return;
      const range = Math.max(0, pin.offsetHeight - el.clientHeight);
      const progress = index <= 0 && offset <= 0 ? 0 : Math.min(1, (index + offset) / count);
      el.scrollTop = pin.offsetTop + progress * range;
    },
    { index: sceneIndex, offset: localOffset, count: HEADINGS.length },
  );

const scrollToEnd = (page: Page) => landing(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
}

const horizontalOverflow = (page: Page) => page.evaluate(() => ({
  document: document.documentElement.scrollWidth,
  landing: document.querySelector<HTMLElement>("[data-testid=landing]")!.scrollWidth,
}));

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("스크롤하면 1장에서 8장까지 바뀌며 주석·주인공 이름표·바닥 문구가 맞고 서버 안내 구획은 없다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(loginButton(page)).toHaveCount(1);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(story(page)).toHaveAttribute("data-step", "1");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: HEADINGS[0] })).toBeVisible();
    await expect(
      page.getByText("체결과 호가는 읽기도 전에 지나갑니다. 빨간 점 하나를 따라가 보세요. tikk이 틱 하나를 어디까지 데려가는지 보입니다.", { exact: true }),
    ).toBeVisible();
    await expect(rail(page).getByRole("button")).toHaveCount(8);
    await expect(rail(page).getByRole("button").nth(0)).toHaveAttribute("aria-current", "step");
    await expect(annotations(page)).toBeVisible();
    await expect(heroTag(page)).toHaveText("체결 1건");
    await expect(caption(page)).toHaveAttribute("aria-hidden", "true");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[0]);
    await expect(page.locator("#landing-note")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "서버에 가는 것 보기" })).toHaveCount(0);
    await shot(page, "landing-scene-01.png", 100);

    const expectedTags: readonly (string | RegExp)[] = [
      "체결 1건",
      "현재가",
      CLOCK_PATTERN,
      RATE_PATTERN,
      "끈 구간",
      "진입",
      "청산",
      "",
    ];

    for (let sceneIndex = 1; sceneIndex < HEADINGS.length; sceneIndex++) {
      const step = sceneIndex + 1;
      await scrollToScene(page, sceneIndex);
      await expect(story(page)).toHaveAttribute("data-step", String(step));
      await expect(loginButton(page)).toBeInViewport();
      await expect(page.getByRole("heading", { name: HEADINGS[sceneIndex]! })).toBeVisible();
      await expect(rail(page).getByRole("button").nth(sceneIndex)).toHaveAttribute("aria-current", "step");
      await expect(caption(page)).toContainText(CAPTION_FIGURES[sceneIndex]!);
      const expectedTag = expectedTags[sceneIndex]!;
      await expect(heroTag(page)).toHaveText(expectedTag);
      if (step === 3) {
        const midClock = (await heroTag(page).textContent()) ?? "";
        await scrollToScene(page, 2, 0.5);
        await expect.poll(async () => {
          const text = (await heroTag(page).textContent()) ?? "";
          return CLOCK_PATTERN.test(text) && text > midClock;
        }).toBe(true);
        await scrollToScene(page, 2, 0.05);
        await expect.poll(async () => {
          const text = (await heroTag(page).textContent()) ?? "";
          return CLOCK_PATTERN.test(text) && text < midClock;
        }).toBe(true);
        await scrollToScene(page, 2, 0.25);
        await expect(heroTag(page)).toHaveText(CLOCK_PATTERN);
      }
      await shot(page, `landing-scene-${String(step).padStart(2, "0")}.png`, 70);
    }

    const fieldCanvas = story(page).locator("canvas.landing-field");
    await expect(fieldCanvas).toHaveCount(1);
    await expect(fieldCanvas).toHaveAttribute("aria-hidden", "true");
    await expect(fieldCanvas).not.toHaveAttribute("aria-label", /.*/);
    await expect(story(page).locator("canvas.landing-still")).toHaveCount(0);
    await expect(story(page).getByRole("img")).toHaveCount(0);

    await scrollToEnd(page);
    await expect(page.getByText(FOOTER_COPY, { exact: true })).toBeInViewport();
    await expect(loginButton(page)).toBeInViewport();

    await scrollToScene(page, 0, 0);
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

    const sixth = rail(page).getByRole("button", { name: "06 검증", exact: true });
    await sixth.click();
    await expect(story(page)).toHaveAttribute("data-step", "6");
    await expect(page.getByRole("heading", { name: HEADINGS[5] })).toBeVisible();
    await expect(sixth).toHaveAttribute("aria-current", "step");

    const first = rail(page).getByRole("button", { name: "01 소음", exact: true });
    await first.click();
    await expect(story(page)).toHaveAttribute("data-step", "1");
    await expect(page.getByRole("heading", { name: HEADINGS[0] })).toBeVisible();
    await expect(first).toHaveAttribute("aria-current", "step");
  });

  test("8장 CTA: 로그아웃이면 로그인 창을 열고 서버 안내 링크는 없다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await scrollToScene(page, 7);
    await expect(story(page)).toHaveAttribute("data-step", "8");
    await expect(page.getByRole("link", { name: "서버에 가는 것 보기" })).toHaveCount(0);

    await ctaLoginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(ctaLoginButton(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(ctaLoginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(ctaLoginButton(page)).toBeFocused();
  });

  test("로컬 모드 /home에서는 작업 영역 열기·바로가기 5개·장별 설명·바닥 문구가 동작한다", async ({ page }) => {
    await page.goto("/home");
    await expect(landing(page)).toBeVisible();
    await expect(headerBar(page).getByRole("link", { name: "작업 영역 열기", exact: true })).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
    await expect(pageShortcuts(page).getByRole("link")).toHaveCount(5);

    await scrollToScene(page, 2);
    await expect(story(page)).toHaveAttribute("data-step", "3");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[2]);
    await expect(heroTag(page)).toHaveText(CLOCK_PATTERN);

    await scrollToScene(page, 7);
    await expect(story(page)).toHaveAttribute("data-step", "8");
    await expect(caption(page)).toContainText(CAPTION_FIGURES[7]);
    const workspaceLink = story(page).getByRole("link", { name: "작업 영역 열기", exact: true });
    await expect(workspaceLink).toBeVisible();
    await expect(workspaceLink).toHaveAttribute("href", "/");
    await expect(ctaLoginButton(page)).toHaveCount(0);
    await shot(page, "landing-home-desktop.png");

    await scrollToEnd(page);
    await expect(page.getByText(FOOTER_COPY, { exact: true })).toBeInViewport();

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

  test("움직임 줄이기: 고정 구간 없이 여덟 장이 모두 보이고 위에서 아래로 놓인다. 장마다 정지 그림이 붙는다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(story(page)).toHaveCSS("position", "static");
    await expect(story(page)).not.toHaveAttribute("data-step", /.*/);
    await expect(page.locator(".landing-slide")).toHaveCount(8);
    let previousTop = -Infinity;
    for (const name of HEADINGS) {
      const heading = page.getByRole("heading", { name });
      await expect(heading).toBeVisible();
      await expect(heading.locator("xpath=..")).toHaveCSS("opacity", "1");
      const box = await heading.boundingBox();
      expect(box!.y).toBeGreaterThan(previousTop);
      previousTop = box!.y;
    }
    await expect(story(page).locator("canvas.landing-field")).toHaveCount(0);
    await expect(story(page).locator(".landing-annotations")).toHaveCount(0);
    await expect(heroTag(page)).toHaveCount(0);
    const stills = story(page).locator("canvas.landing-still");
    await expect(stills).toHaveCount(8);
    for (let index = 0; index < 8; index++) {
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
    await expect(page.getByText(FOOTER_COPY, { exact: true })).toBeInViewport();
    await expect(loginButton(page)).toBeInViewport();
  });
});

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("가로 스크롤이 없고 여덟 장 제목·주석 숨김·로그인 창 단추가 화면 폭 안에 들어온다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(page.locator(".landing-rail")).not.toBeVisible();
    await expect(annotations(page)).not.toBeVisible();
    await shot(page, "landing-phone.png", 100);

    for (let sceneIndex = 0; sceneIndex < HEADINGS.length; sceneIndex++) {
      const step = sceneIndex + 1;
      await scrollToScene(page, sceneIndex, sceneIndex === 0 ? 0 : 0.2);
      await expect(story(page)).toHaveAttribute("data-step", String(step));
      const heading = page.getByRole("heading", { name: HEADINGS[sceneIndex]! });
      await expect(heading).toBeVisible();
      await expectInsideWidth(heading, 390);
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(caption(page)).toBeVisible();
      await expect(caption(page)).toContainText(CAPTION_FIGURES[sceneIndex]!);
      await expectInsideWidth(caption(page), 390);
      const overflow = await horizontalOverflow(page);
      expect(overflow.document).toBeLessThanOrEqual(390);
      expect(overflow.landing).toBeLessThanOrEqual(390);
    }

    await scrollToScene(page, 0, 0);
    await expectInsideWidth(loginButton(page), 390);
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    for (const name of ["Google로 로그인", "네이버 로그인"]) await expectInsideWidth(loginDialog(page).getByRole("button", { name }), 390);
    await expectInsideWidth(loginDialog(page), 390);
    await shot(page, "landing-login-phone.png");

    await page.keyboard.press("Escape");
    await scrollToEnd(page);
    await expect(page.getByText(FOOTER_COPY, { exact: true })).toBeInViewport();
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
