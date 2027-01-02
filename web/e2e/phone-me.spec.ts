import type { Locator } from "@playwright/test";
import { seedVaultKeys, showDirectMeta, test } from "./fixtures/direct-app";
import type { PublicSession } from "./fixtures/public-mode-data";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect, test as localTest } from "./harness";
import { setupPublicOpsSession } from "./fixtures/operator/opsData";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, phoneTab } from "./phone";

const PUBLIC_SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-27T09:30:00+09:00") / 1000,
};

const FORBIDDEN_CONNECTION_PATTERN = /(키움|한투|한국투자|점검|장애|kiwoom|kis)/i;

test.use({ clockStart: "20261127103000", ...PHONE });

test("공개 모드는 개인 엔진에 연결돼 있어도 증권사 계좌 하위 보기에서 막힘을 보이고 계좌 조회를 보내지 않는다", async ({ page, context, kiwoom, gateway }) => {
  await showDirectMeta(context, gateway);
  kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };

  await seedVaultKeys(page, [KEY_ONE]);
  await page.goto("/?screen=me&section=settings");
  await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);

  await mePane.getByTestId("phone-me-broker-row").click();
  await expect(mePane.getByTestId("phone-me-screen")).toHaveAttribute("data-me-view", "broker");

  const accountSection = mePane.getByTestId("phone-me-account-section");
  await expect(accountSection).toContainText("이 기기에서는 계좌를 볼 수 없습니다");
  await expect(accountSection).toHaveAttribute("data-leased-quotes", "0");
  await expect(accountSection.getByTestId("phone-me-balance-hero")).toHaveCount(0);
  await expect(accountSection.getByTestId("phone-me-holdings")).toHaveCount(0);
  await expect(accountSection.getByTestId("phone-me-open-orders")).toHaveCount(0);
  await expect(accountSection.getByRole("button", { name: /^(주문|매수|매도|정정|취소|일괄 취소)$/ })).toHaveCount(0);
  expect(await accountSection.innerText()).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);
  expect(kiwoom.apiRequests.filter((request) => request.apiId === "kt00018" || request.apiId === "ka10075")).toEqual([]);

  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await mePane.getByTestId("phone-me-broker-back").click();
  await expect(mePane.getByTestId("phone-me-screen")).toHaveAttribute("data-me-view", "list");
});

localTest("게이트웨이가 없는 로컬 모드는 평탄 목록에서 증권사 계좌를 열면 연결 안 됨을 보이고 주문·계좌 요청을 보내지 않는다", async ({ page, scenario }) => {
  await page.goto("/?screen=me&section=settings");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);

  await mePane.getByTestId("phone-me-broker-row").click();
  await expect(mePane.getByTestId("phone-me-account-section")).toContainText("연결 안 됨");
  const paths = scenario.requests.map((r) => new URL(r.url()).pathname);
  expect(paths.filter((p) => p.startsWith("/api/trading") || p === "/api/system/orders")).toEqual([]);

  await mePane.getByRole("button", { name: "연결 설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "시스템 설정" })).toBeVisible();
});

test("공개 모드에서는 계좌 요청이 0건이고 평탄 설정 목록과 계정 카드를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  let tradingRequests = 0;
  let ordersRequests = 0;

  scenario.on(
    (url) => url.pathname.startsWith("/api/trading/"),
    () => {
      tradingRequests += 1;
      return { status: 404, body: {} };
    },
  );
  scenario.on(
    (url) => url.pathname === "/api/system/orders",
    () => {
      ordersRequests += 1;
      return { status: 404, body: {} };
    },
  );

  await page.goto("/?screen=me&section=settings");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);

  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByTestId("phone-me-account-settings-row")).toBeVisible();
  await expect(mePane.getByRole("group", { name: "색상" })).toBeVisible();
  await expect(mePane.getByRole("group", { name: "목록 줄 높이" })).toBeVisible();
  expect(await mePane.innerText()).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  await mePane.getByTestId("phone-me-broker-row").click();
  const accountSection = mePane.getByTestId("phone-me-account-section");
  await expect(accountSection).toContainText("이 기기에서는 계좌를 볼 수 없습니다");
  await expect(accountSection).toHaveAttribute("data-leased-quotes", "0");
  await expect(accountSection.getByRole("button", { name: /^(주문|매수|매도|정정|취소)$/ })).toHaveCount(0);
  expect(await accountSection.innerText()).not.toMatch(FORBIDDEN_CONNECTION_PATTERN);

  expect(tradingRequests).toBe(0);
  expect(ordersRequests).toBe(0);
});

const ME_ITEMS = [
  { name: "매매 복기", address: /\/journal$/ },
  { name: "백테스트", address: /\/backtest$/ },
  { name: "채팅", address: /screen=chat/ },
  { name: "게시판", address: /\/board$/ },
  { name: "요청사항", address: /\/requests$/ },
  { name: "오류 신고", address: /\/requests$/ },
  { name: "운영", address: /\/ops$/ },
  { name: "설정", address: /screen=me&section=settings/ },
];

async function expectButtonNames(buttons: Locator, names: readonly string[]): Promise<void> {
  await expect(buttons).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(buttons.nth(index)).toHaveAccessibleName(name);
}

for (const width of [360, 390]) {
  for (const theme of ["dark", "light"]) {
    localTest(`${width}px ${theme} 내 것은 56px 줄에 모든 항목이 있고 가로로 넘치지 않는다`, async ({ page, scenario }) => {
      setupPublicOpsSession(scenario, { roles: ["operator"] });
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/?screen=me");
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const menu = page.getByRole("navigation", { name: "내 것" });
      await expectButtonNames(menu.getByRole("button"), ME_ITEMS.map((item) => item.name));
      await expectButtonNames(menu.getByRole("group", { name: "커뮤니티" }).getByRole("button"), ["채팅", "게시판", "요청사항", "오류 신고"]);
      for (const row of await menu.getByRole("button").all()) {
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(56);
      }
      await expectNoHorizontalScroll(page);
      await expectTouchTargets(page);
    });
  }
}

localTest("내 것의 모든 항목은 눌러 그 화면으로 간다", async ({ page, scenario }) => {
  setupPublicOpsSession(scenario, { roles: ["operator"] });
  await page.goto("/?screen=me");
  const menu = page.getByRole("navigation", { name: "내 것" });
  for (const item of ME_ITEMS) {
    await menu.getByRole("button", { name: item.name, exact: true }).click();
    await expect(page).toHaveURL(item.address);
    await phoneTab(page, "내 것").click();
    await expect(menu).toBeVisible();
  }
});
