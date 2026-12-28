import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import type { LoginLinkOffer } from "../src/api/generated/contract/LoginLinkOffer";
import type { LoginProgress } from "../src/api/generated/contract/LoginProgress";
import { expect, expectMenuOpened, test, type Scenario } from "./harness";
import { PHONE } from "./phone";
import { accountPopover } from "./system-menu";

const SCREENS = path.resolve("../target/ux-screens");
const EMAIL = "me@example.test";
const OFFER_ID = "synthetic-offer-id-00000000000000000000000";
const TOKEN = "synthetic-link-token-0000000000000000000000";

const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;
const loginButton = (page: Page) => page.getByRole("button", { name: "로그인", exact: true });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });
const codeInput = (page: Page) => page.getByRole("textbox", { name: "숫자 6자리" });
const emailInput = (page: Page) => page.getByRole("textbox", { name: "이메일" });
const bodiesOf = (scenario: Scenario, pathname: string) => scenario.requests.filter((r) => pathOf(r) === pathname).map((r) => r.postDataJSON() as unknown);

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, `email-login-${name}.png`), animations: "disabled" });
}

function serveEmailLogin(scenario: Scenario) {
  scenario.publicMode.enable(null);
  scenario.reply("/v1/login-methods", { body: { methods: ["email", "google", "naver"] } });
  scenario.on("/v1/email-login", () => ({ body: { expiresAt: scenario.now / 1000 + 600 } }));
}

function progressReply(scenario: Scenario, pathname: string, ...replies: LoginProgress[]) {
  let next = 0;
  scenario.on(pathname, () => {
    const progress = replies[Math.min(next++, replies.length - 1)]!;
    if (progress.state === "signed_in") scenario.publicMode.session = { provider: "email", createdAt: scenario.now / 1000 };
    return { body: progress };
  });
}

function serveOffer(scenario: Scenario, offer: LoginLinkOffer) {
  serveEmailLogin(scenario);
  scenario.reply("/v1/login-link", { body: offer });
}

async function sendMail(page: Page) {
  await page.goto("/");
  await loginButton(page).click();
  await emailInput(page).fill(EMAIL);
  await page.getByRole("button", { name: "메일로 계속하기" }).click();
  await expect(page.getByRole("heading", { name: "메일을 확인하세요" })).toBeVisible();
}

const DEVICES = [
  { device: "pc", use: { viewport: { width: 1440, height: 900 } } },
  { device: "phone", use: PHONE },
] as const;

for (const { device, use } of DEVICES) {
  test.describe(`로그인 창 ${device}`, () => {
    test.use(use);

    test("이메일 입력이 맨 위에 있고 Google·네이버는 그 아래에 작게 있다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      await page.goto("/");
      await loginButton(page).click();
      const dialog = loginDialog(page);
      await expect(emailInput(page)).toBeVisible();
      if (device === "pc") await expectMenuOpened(dialog);
      const next = dialog.getByRole("button", { name: "메일로 계속하기" });
      await expect(next).toBeDisabled();
      const google = dialog.getByRole("button", { name: "Google로 로그인" });
      const naver = dialog.getByRole("button", { name: "네이버 로그인" });
      const [input, primary, first, second] = await Promise.all([emailInput(page), next, google, naver].map(async (part) => (await part.boundingBox())!));
      expect(primary!.y).toBeGreaterThan(input!.y);
      expect(first!.y).toBeGreaterThan(primary!.y + primary!.height);
      expect(first!.height).toBeLessThan(primary!.height);
      expect(second!.y).toBe(first!.y);
      expect(second!.x).toBeGreaterThan(first!.x);
      await expect(dialog).toContainText("계속하면 이용약관과 개인정보처리방침에 동의합니다. 처음이면 계정이 만들어집니다. 만 14세 미만은 가입할 수 없습니다.");
      await expect(dialog).not.toContainText("서로 다른 계정");
      if (device === "pc") {
        const panel = (await dialog.boundingBox())!;
        expect(panel.width).toBe(320);
        expect(panel.x + panel.width).toBeLessThanOrEqual(1440);
      }
      await emailInput(page).fill(EMAIL);
      await expect(next).toBeEnabled();
      await shot(page, `entry-${device}`);
    });

    test("메일을 보내고 붙여넣은 숫자 6자리는 저절로 제출돼 로그인하고 보던 화면으로 돌아간다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      progressReply(scenario, "/v1/email-login/code", { state: "signed_in", returnTo: "/" });
      await sendMail(page);
      expect(bodiesOf(scenario, "/v1/email-login")).toEqual([{ email: EMAIL, returnTo: "/", appLogin: null }]);
      await expect(page.getByText(EMAIL)).toBeVisible();
      await expect(page.getByText("메일의 로그인 단추를 누르거나, 숫자 6자리를 넣으세요.")).toBeVisible();
      await expect(page.getByRole("button", { name: "다시 받기" })).toBeDisabled();
      await expect(codeInput(page)).toBeFocused();
      await shot(page, `sent-${device}`);

      await codeInput(page).fill("482 913");
      await expect(loginButton(page)).toHaveCount(0);
      expect(bodiesOf(scenario, "/v1/email-login/code")).toEqual([{ code: "482913" }]);
      expect(await page.evaluate(() => sessionStorage.getItem("vv.email-login"))).toBeNull();
      expect(await page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBeNull();
    });

    test("숫자가 틀리면 남은 횟수를 보이고 5번 틀리면 새 메일을 받게 한다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      progressReply(scenario, "/v1/email-login/code", { state: "wrong_code", attemptsLeft: 4 }, { state: "code_spent" });
      await sendMail(page);

      await codeInput(page).fill("111111");
      await expect(page.getByRole("alert")).toHaveText("숫자가 맞지 않습니다. 4번 더 넣을 수 있습니다.");
      await expect(codeInput(page)).toHaveValue("");
      await shot(page, `wrong-${device}`);

      await codeInput(page).fill("222222");
      await expect(page.getByRole("alert")).toHaveText("5번 틀려서 이 숫자는 쓸 수 없습니다. 메일을 다시 받으세요.");
      await expect(codeInput(page)).toHaveCount(0);
      await shot(page, `spent-${device}`);

      await page.getByRole("button", { name: "메일 다시 받기" }).click();
      await expect(codeInput(page)).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      expect(bodiesOf(scenario, "/v1/email-login")).toHaveLength(2);
    });

    test("오늘 더 넣을 수 없으면 숫자 칸 대신 메일의 단추를 누르라고 알린다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      progressReply(scenario, "/v1/email-login/code", { state: "code_blocked_today" });
      await sendMail(page);
      await codeInput(page).fill("111111");
      await expect(page.getByRole("alert")).toHaveText("오늘은 숫자를 더 넣을 수 없습니다. 메일의 로그인 단추를 누르세요.");
      await expect(codeInput(page)).toHaveCount(0);
      await shot(page, `blocked-${device}`);
    });

    test("30초 뒤 다시 받기가 열리고 10분이 지나면 화면이 스스로 시간 지남이 된다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      await page.clock.install({ time: scenario.now });
      await sendMail(page);
      const again = page.getByRole("button", { name: "다시 받기" });
      await expect(again).toBeDisabled();
      await page.clock.fastForward("00:31");
      await expect(again).toBeEnabled();
      await page.clock.fastForward("10:00");
      await expect(page.getByRole("alert")).toHaveText("시간이 지났습니다. 메일을 다시 받으세요.");
      await expect(page.getByRole("button", { name: "메일 다시 받기" })).toBeVisible();
      await shot(page, `expired-${device}`);
    });

    test("여러 번 요청해 거절되면 잠시 뒤 다시 받으라고 알린다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      await page.clock.install({ time: scenario.now });
      await sendMail(page);
      scenario.reply("/v1/email-login", { status: 429, headers: { "Retry-After": "600" }, body: { code: "mail_limited", message: "" } });
      await page.clock.fastForward("00:31");
      await page.getByRole("button", { name: "다시 받기" }).click();
      await expect(page.getByRole("alert")).toHaveText("메일을 여러 번 보냈습니다. 잠시 뒤 다시 받으세요.");
      await expect(codeInput(page)).toBeVisible();
      await shot(page, `limited-${device}`);
    });

    test("메일 발송에 실패하면 입력 화면에 남아 알린다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      scenario.reply("/v1/email-login", { status: 503, body: { code: "mail_failed", message: "" } });
      await page.goto("/");
      await loginButton(page).click();
      await emailInput(page).fill(EMAIL);
      await page.getByRole("button", { name: "메일로 계속하기" }).click();
      await expect(page.getByRole("alert")).toHaveText("메일을 보내지 못했습니다. 잠시 뒤 다시 시도하세요.");
      await expect(emailInput(page)).toHaveValue(EMAIL);
      await shot(page, `mail-failed-${device}`);
    });

    test("새로고침해도 메일 확인 화면이 이어지고 바꾸기는 주소를 남긴 채 입력으로 돌아간다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      await sendMail(page);
      await page.reload();
      await expect(codeInput(page)).toBeVisible();
      await expect(page.getByText(EMAIL)).toBeVisible();
      expect(await page.evaluate(() => Object.keys(JSON.parse(sessionStorage.getItem("vv.email-login")!)))).toEqual(["email", "expiresAtMs", "resendAtMs", "offerId"]);

      await page.getByRole("button", { name: "바꾸기", exact: true }).click();
      await expect(emailInput(page)).toHaveValue(EMAIL);
      expect(await page.evaluate(() => sessionStorage.getItem("vv.email-login"))).toBeNull();
    });
  });

  test.describe(`메일 링크 ${device}`, () => {
    test.use(use);

    test("요청한 브라우저에서 열면 주소에서 토큰을 지우고 숫자 없이 보던 화면으로 돌아간다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      scenario.publicMode.session = null;
      const link = scenario.hold("/v1/email-login/link");
      await page.goto(`/login#token=${TOKEN}`);
      const request = await link.received;
      expect(request.method()).toBe("POST");
      expect(request.postDataJSON()).toEqual({ token: TOKEN });
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole("status")).toHaveText("로그인하는 중입니다");
      scenario.publicMode.session = { provider: "email", createdAt: scenario.now / 1000 };
      link.reply({ body: { state: "signed_in", returnTo: "/?from=mail" } satisfies LoginProgress });
      await expect(page).toHaveURL(/\/\?from=mail$/);
      await expect(loginButton(page)).toHaveCount(0);
      expect(bodiesOf(scenario, "/v1/email-login/link")).toHaveLength(1);
    });

    test("다른 브라우저에서 열면 숫자를 보이고 눌러야만 이 기기에서 로그인한다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      progressReply(scenario, "/v1/email-login/link", { state: "other_browser", code: "482913" });
      progressReply(scenario, "/v1/email-login/this-device", { state: "signed_in", returnTo: "/" });
      await page.goto(`/login#token=${TOKEN}`);
      await expect(page.getByRole("heading", { name: "로그인하던 화면에 이 숫자를 넣으세요" })).toBeVisible();
      await expect(page.getByText("482 913")).toBeVisible();
      await expect(page).toHaveURL(/\/login$/);
      expect(bodiesOf(scenario, "/v1/email-login/this-device")).toEqual([]);
      await shot(page, `other-browser-${device}`);

      await page.getByRole("button", { name: "이 기기에서 로그인" }).click();
      await expect(loginButton(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/$/);
      expect(bodiesOf(scenario, "/v1/email-login/this-device")).toEqual([{ token: TOKEN }]);
    });

    test("지난 링크는 알리고 다시 로그인하면 이메일 입력이 열린다", async ({ page, scenario }) => {
      serveEmailLogin(scenario);
      progressReply(scenario, "/v1/email-login/link", { state: "expired" });
      await page.goto(`/login#token=${TOKEN}`);
      await expect(page.getByRole("heading", { name: "이미 썼거나 시간이 지난 링크입니다" })).toBeVisible();
      await shot(page, `used-link-${device}`);
      await page.getByRole("button", { name: "다시 로그인" }).click();
      await expect(emailInput(page)).toBeVisible();
    });
  });

  test.describe(`계정 연결 선택 ${device}`, () => {
    test.use(use);

    for (const { provider, name } of [{ provider: "google", name: "Google" }, { provider: "naver", name: "네이버" }] as const) {
      test(`이메일을 확인한 뒤 ${name} 계정이 있으면 확인하고 연결하거나 새 계정을 고른다`, async ({ page, scenario }) => {
        serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: [provider] });
        await page.goto("/login");
        await expect(page.getByRole("heading", { name: "이미 쓰던 계정이 있습니다" })).toBeVisible();
        await expect(page.getByText(`${EMAIL} 주소로 만든 ${name} 계정이 있습니다.`)).toBeVisible();
        await expect(page.getByRole("button", { name: "새 계정 만들기" })).toBeVisible();
        await shot(page, `choose-${provider}-${device}`);

        const started = page.waitForRequest((request) => pathOf(request) === `/v1/auth/${provider}/start`);
        scenario.reply(`/v1/auth/${provider}/start`, { body: {} });
        await page.getByRole("button", { name: `${name}로 확인하고 연결` }).click();
        expect(new URL((await started).url()).search).toBe(`?link=${OFFER_ID}`);
      });
    }

    test("외부 로그인을 확인한 뒤에는 메일 숫자로 연결한다", async ({ page, scenario }) => {
      serveOffer(scenario, { id: OFFER_ID, verified: "google", email: EMAIL, candidates: ["email"] });
      scenario.on("/v1/login-link/email", () => ({ body: { expiresAt: scenario.now / 1000 + 600 } }));
      progressReply(scenario, "/v1/email-login/code", { state: "signed_in", returnTo: "/" });
      await page.goto("/login");
      await page.getByRole("button", { name: "메일로 확인하고 연결" }).click();
      await expect(page.getByRole("heading", { name: "메일을 확인하세요" })).toBeVisible();
      await shot(page, `link-code-${device}`);
      await codeInput(page).fill("482913");
      await expect(loginButton(page)).toHaveCount(0);
      expect(bodiesOf(scenario, "/v1/login-link/email")).toEqual([{ id: OFFER_ID }]);
    });
  });
}

test("숫자를 넣었는데 고를 것이 있으면 연결 선택 화면으로 간다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
  progressReply(scenario, "/v1/email-login/code", { state: "choose_link" });
  await sendMail(page);
  await codeInput(page).fill("482913");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Google로 확인하고 연결" })).toBeVisible();
});

test("링크를 연 뒤 고를 것이 있으면 연결 선택 화면으로 간다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
  progressReply(scenario, "/v1/email-login/link", { state: "choose_link" });
  await page.goto(`/login#token=${TOKEN}`);
  await expect(page.getByRole("button", { name: "Google로 확인하고 연결" })).toBeVisible();
  expect(bodiesOf(scenario, "/v1/email-login/link")).toHaveLength(1);
});

test("이 기기에서 로그인했는데 고를 것이 있으면 연결 선택 화면으로 간다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
  progressReply(scenario, "/v1/email-login/link", { state: "other_browser", code: "482913" });
  progressReply(scenario, "/v1/email-login/this-device", { state: "choose_link" });
  await page.goto(`/login#token=${TOKEN}`);
  await page.getByRole("button", { name: "이 기기에서 로그인" }).click();
  await expect(page.getByRole("button", { name: "Google로 확인하고 연결" })).toBeVisible();
  expect(bodiesOf(scenario, "/v1/email-login/this-device")).toEqual([{ token: TOKEN }]);
});

test("이메일로 로그인한 계정은 내 정보에 이메일로 로그인으로 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable({ provider: "email", createdAt: scenario.now / 1000, email: EMAIL });
  await page.goto("/chart");
  await page.getByTestId("account-menu-button").click();
  const menu = accountPopover(page);
  await menu.getByTitle("계정 설정 열기").click();
  const myInfo = page.getByRole("region", { name: "내 정보" });
  await expect(myInfo.getByText("이메일로 로그인")).toBeVisible();
  await expect(myInfo.getByText(EMAIL, { exact: true })).toBeVisible();
});

for (const { provider, shown, hidden } of [
  { provider: "email", shown: "이메일로 로그인", hidden: "네이버로 로그인" },
  { provider: "naver", shown: "네이버로 로그인", hidden: "이메일로 로그인" },
] as const) {
  test(`이메일과 네이버를 연결한 계정이 ${provider}로 로그인하면 내 정보에 ${shown}만 보이고 탈퇴에 네이버 연동 해제 안내가 보인다`, async ({ page, scenario }) => {
    scenario.publicMode.enable({ provider, linkedProviders: ["email", "naver"], createdAt: scenario.now / 1000, email: EMAIL });
    await page.goto("/chart");
    await page.getByTestId("account-menu-button").click();
    const menu = accountPopover(page);
    await menu.getByTitle("계정 설정 열기").click();
    const myInfo = page.getByRole("region", { name: "내 정보" });
    await expect(myInfo.getByText(shown)).toBeVisible();
    await expect(myInfo.getByText(hidden)).toHaveCount(0);
    await page.getByRole("button", { name: "계정 삭제…" }).click();
    await expect(page.getByRole("alertdialog", { name: "계정을 삭제할까요?" })).toContainText("네이버 계정 설정에서 직접 해제할 수 있습니다");
  });
}

test("새 계정 만들기는 로그인해 첫 화면으로 간다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
  progressReply(scenario, "/v1/login-link/new-account", { state: "signed_in", returnTo: "/" });
  await page.goto("/login");
  await page.getByRole("button", { name: "새 계정 만들기" }).click();
  await expect(loginButton(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(bodiesOf(scenario, "/v1/login-link/new-account")).toEqual([{ id: OFFER_ID }]);
});

for (const { reason, text } of [
  { reason: "link_mismatch", text: "고른 계정이 이 이메일의 계정이 아니어서 연결하지 않았습니다. 다시 고르세요" },
  { reason: "cancelled", text: "로그인을 취소했습니다" },
]) {
  test(`연결 실패 ${reason}는 선택 화면 안에 알린다`, async ({ page, scenario }) => {
    serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
    await page.goto(`/login?login=error&reason=${reason}`);
    await expect(page.getByRole("alert")).toHaveText(text);
    await expect(page.getByRole("button", { name: "Google로 확인하고 연결" })).toBeEnabled();
    await expect(page).toHaveURL(/\/login$/);
  });
}

test("연결 제안이 없으면 /login은 첫 화면으로 보낸다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  scenario.reply("/v1/login-link", { status: 404, body: { code: "not_found", message: "" } });
  await page.goto("/login");
  await expect(page).toHaveURL(/\/$/);
  await expect(loginButton(page)).toBeVisible();
});

const EXPIRED_OFFER = "시간이 지났습니다. 처음부터 다시 로그인하세요.";
const NOT_FOUND = { status: 404, body: { code: "not_found", message: "" } } as const;

async function expectRestart(page: Page) {
  await expect(page.getByText(EXPIRED_OFFER)).toBeVisible();
  await page.getByRole("button", { name: "다시 로그인" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(loginButton(page)).toBeVisible();
}

test("만료돼 사라진 연결 제안은 그 화면에서 처음부터 다시 로그인하라고 알린다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  scenario.reply("/v1/login-link", NOT_FOUND);
  await page.goto("/login?login=error&reason=link_expired");
  await expectRestart(page);
});

for (const { title, pathname, button, reply } of [
  { title: "연결 메일을", pathname: "/v1/login-link/email", button: "메일로 확인하고 연결", reply: NOT_FOUND },
  { title: "새 계정 만들기를", pathname: "/v1/login-link/new-account", button: "새 계정 만들기", reply: { body: { state: "expired" } satisfies LoginProgress } },
]) {
  test(`${title} 누를 때 제안이 사라졌으면 처음부터 다시 로그인하라고 알린다`, async ({ page, scenario }) => {
    serveOffer(scenario, { id: OFFER_ID, verified: "google", email: EMAIL, candidates: ["email"] });
    scenario.reply(pathname, reply);
    await page.goto("/login");
    await page.getByRole("button", { name: button }).click();
    await expectRestart(page);
  });
}

test("남은 시간이 짧은 메일도 30초가 지나야 다시 받을 수 있다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  scenario.on("/v1/email-login", () => ({ body: { expiresAt: scenario.now / 1000 + 90 } }));
  await page.clock.install({ time: scenario.now });
  await sendMail(page);
  const resend = page.getByRole("button", { name: "다시 받기" });
  await expect(resend).toBeDisabled();
  await page.clock.fastForward("00:31");
  await expect(resend).toBeEnabled();
});

test("앱 로그인 화면은 이메일 입력부터 보이고 숫자를 넣으면 앱으로 넘긴다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  const handoff = "http://127.0.0.1:53111/callback?code=synthetic";
  await page.route("http://127.0.0.1:53111/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>app</title>" }));
  progressReply(scenario, "/v1/email-login/code", { state: "app_handoff", location: handoff });
  await page.goto("/login?app=synthetic-app-login");
  await emailInput(page).fill(EMAIL);
  await page.getByRole("button", { name: "메일로 계속하기" }).click();
  await codeInput(page).fill("482913");
  await expect(page).toHaveURL(handoff);
  expect(bodiesOf(scenario, "/v1/email-login")).toEqual([{ email: EMAIL, returnTo: "/", appLogin: "synthetic-app-login" }]);
});

for (const { title, reply } of [
  { title: "email 방식이 꺼져 있으면", reply: { body: { methods: ["google", "naver"] } } },
  { title: "방식 조회가 실패하면", reply: { status: 500, body: { code: "internal", message: "" } } },
]) {
  test(`${title} 이메일 칸 없이 Google·네이버만 보인다`, async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    scenario.reply("/v1/login-methods", reply);
    await page.goto("/");
    await loginButton(page).click();
    await expect(loginDialog(page).getByRole("button", { name: "Google로 로그인" })).toBeVisible();
    await expect(loginDialog(page).getByRole("button", { name: "네이버 로그인" })).toBeVisible();
    await expect(emailInput(page)).toHaveCount(0);
    await expect(loginDialog(page).getByRole("button", { name: "메일로 계속하기" })).toHaveCount(0);
    await shot(page, reply.status === 500 ? "methods-failed-pc" : "no-email-pc");
  });
}

test("데스크톱 앱의 이메일로 로그인은 기본 브라우저를 열고 보던 화면 표시를 남기지 않는다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Object.assign(window, { __CALLS__: calls, __TAURI_INTERNALS__: { invoke: async (command: string, args: unknown) => { calls.push({ command, args }); } } });
  });
  await page.goto("/");
  await loginButton(page).click();
  await expect(emailInput(page)).toHaveCount(0);
  await loginDialog(page).getByRole("button", { name: "이메일로 로그인" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __CALLS__: { command: string }[] }).__CALLS__.filter((call) => call.command === "begin_login"))).toEqual([
    { command: "begin_login", args: { provider: "email" } },
  ]);
  expect(await page.evaluate(() => sessionStorage.getItem("vv.login-started"))).toBeNull();
  await shot(page, "desktop-app-pc");
});

for (const { title, button, shown } of [
  { title: "이메일", button: "이메일로 로그인", shown: "이 앱 버전은 이메일 로그인을 지원하지 않습니다. 앱을 업데이트하세요." },
  { title: "Google", button: "Google로 로그인", shown: "지원하지 않는 로그인 방식입니다" },
]) {
  test(`옛 데스크톱 앱이 ${title} 로그인을 거절하면 무엇을 해야 하는지 알린다`, async ({ page, scenario }) => {
    serveEmailLogin(scenario);
    await page.addInitScript(() => {
      Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => (command === "begin_login" ? Promise.reject("지원하지 않는 로그인 방식입니다") : undefined) } });
    });
    await page.goto("/");
    await loginButton(page).click();
    await loginDialog(page).getByRole("button", { name: button }).click();
    await expect(loginDialog(page).getByRole("alert")).toHaveText(shown);
  });
}

test("다른 브라우저의 숫자 화면은 새로고침해도 이어지고 토큰은 그 기록 항목 밖에 남지 않는다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  progressReply(scenario, "/v1/email-login/link", { state: "other_browser", code: "482913" });
  await page.goto(`/login#token=${TOKEN}`);
  await expect(page.getByText("482 913")).toBeVisible();
  await page.reload();
  await expect(page.getByText("482 913")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(bodiesOf(scenario, "/v1/email-login/link")).toEqual([{ token: TOKEN }, { token: TOKEN }]);
  const stored = await page.evaluate(() => JSON.stringify([Object.entries(sessionStorage), Object.entries(localStorage)]));
  expect(stored).not.toContain(TOKEN);
});

test("지난 링크에서 다시 로그인해 고를 것이 생기면 앞 링크의 토큰이 아니라 연결 선택을 보인다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "email", email: EMAIL, candidates: ["google"] });
  progressReply(scenario, "/v1/email-login/link", { state: "expired" });
  progressReply(scenario, "/v1/email-login/code", { state: "choose_link" });
  await page.goto(`/login#token=${TOKEN}`);
  await page.getByRole("button", { name: "다시 로그인" }).click();
  await emailInput(page).fill(EMAIL);
  await page.getByRole("button", { name: "메일로 계속하기" }).click();
  await codeInput(page).fill("482913");
  await expect(page.getByRole("button", { name: "Google로 확인하고 연결" })).toBeVisible();
  expect(bodiesOf(scenario, "/v1/email-login/link")).toHaveLength(1);
});

test("링크로 로그인한 뒤 뒤로 가도 쓴 토큰을 다시 보내지 않는다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  scenario.reply("/v1/login-link", NOT_FOUND);
  progressReply(scenario, "/v1/email-login/link", { state: "signed_in", returnTo: "/?from=mail" });
  await page.goto(`/login#token=${TOKEN}`);
  await expect(page).toHaveURL(/\/\?from=mail$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  expect(bodiesOf(scenario, "/v1/email-login/link")).toHaveLength(1);
});

test("일반 로그인 메일을 기다리던 탭에 같은 주소의 연결 제안이 오면 선택 화면이 보인다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "google", email: EMAIL, candidates: ["email"] });
  await sendMail(page);
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "이미 쓰던 계정이 있습니다" })).toBeVisible();
  await expect(page.getByRole("button", { name: "메일로 확인하고 연결" })).toBeEnabled();
});

test("연결 메일을 기다리는 상태는 그 제안의 연결 화면만 이어받는다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "google", email: EMAIL, candidates: ["email"] });
  scenario.on("/v1/login-link/email", () => ({ body: { expiresAt: scenario.now / 1000 + 600 } }));
  await page.goto("/login");
  await page.getByRole("button", { name: "메일로 확인하고 연결" }).click();
  await expect(codeInput(page)).toBeVisible();
  await page.reload();
  await expect(codeInput(page)).toBeVisible();

  await page.goto("/");
  await expect(loginDialog(page)).toHaveCount(0);
  await loginButton(page).click();
  await expect(emailInput(page)).toHaveValue("");

  scenario.reply("/v1/login-link", { body: { id: "another-offer", verified: "google", email: EMAIL, candidates: ["email"] } satisfies LoginLinkOffer });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "메일로 확인하고 연결" })).toBeVisible();
});

const signInElsewhere = (scenario: Scenario) => {
  scenario.publicMode.session = { provider: "email", createdAt: scenario.now / 1000 };
};
const sessionReads = (scenario: Scenario) => scenario.requests.filter((r) => pathOf(r) === "/v1/session").length;

for (const event of ["focus", "visibilitychange"] as const) {
  test(`다른 탭에서 링크로 로그인하면 원래 탭이 ${event}로 다시 보일 때 로그인된 화면이 된다`, async ({ page, scenario }) => {
    serveEmailLogin(scenario);
    await sendMail(page);
    const before = sessionReads(scenario);
    await page.evaluate((name) => (name === "focus" ? window : document).dispatchEvent(new Event(name)), event);
    await expect.poll(() => sessionReads(scenario)).toBeGreaterThan(before);
    await expect(page.getByRole("heading", { name: "메일을 확인하세요" })).toBeVisible();

    signInElsewhere(scenario);
    await page.evaluate((name) => (name === "focus" ? window : document).dispatchEvent(new Event(name)), event);
    await expect(loginButton(page)).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("vv.email-login"))).toBeNull();
  });
}

test("다른 탭에서 로그인한 뒤 원래 탭에 숫자를 넣으면 로그인된 화면이 된다", async ({ page, scenario }) => {
  serveEmailLogin(scenario);
  progressReply(scenario, "/v1/email-login/code", { state: "expired" });
  await sendMail(page);
  signInElsewhere(scenario);
  await codeInput(page).fill("482913");
  await expect(loginButton(page)).toHaveCount(0);
});

test("앱 로그인 화면과 연결 화면은 다른 탭의 로그인을 따라가지 않는다", async ({ page, scenario }) => {
  serveOffer(scenario, { id: OFFER_ID, verified: "google", email: EMAIL, candidates: ["email"] });
  scenario.on("/v1/login-link/email", () => ({ body: { expiresAt: scenario.now / 1000 + 600 } }));
  for (const open of [
    async () => {
      await page.goto("/login?app=synthetic-app-request");
      await emailInput(page).fill(EMAIL);
      await page.getByRole("button", { name: "메일로 계속하기" }).click();
    },
    async () => {
      await page.goto("/login");
      await page.getByRole("button", { name: "메일로 확인하고 연결" }).click();
    },
  ]) {
    await open();
    await expect(codeInput(page)).toBeVisible();
    signInElsewhere(scenario);
    const before = sessionReads(scenario);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
    expect(sessionReads(scenario)).toBe(before);
    await expect(codeInput(page)).toBeVisible();
    scenario.publicMode.session = null;
  }
});
