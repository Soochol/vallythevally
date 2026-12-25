import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { PUBLIC_APP_BASE_POLICY } from "../src/vault/headers";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expect, test } from "./harness";
import { openPhoneMenuItem } from "./phone";

const SCREENS = path.resolve("../target/ux-screens");
const NAVER_SESSION: PublicSession = {
  provider: "naver",
  createdAt: Date.parse("2026-12-07T09:30:00+09:00") / 1000,
  nickname: "별빛",
  email: "star@example.test",
};

const SIGNUP_PAUSED_COPY = "지금은 새 가입을 잠시 받지 않습니다. 이미 가입한 계정은 그대로 로그인할 수 있습니다.";
const ACCOUNT_LIMIT_COPY = "가입 인원이 가득 찼습니다. 자리가 나면 다시 열립니다.";
const RATE_LIMITED_COPY = "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.";

async function shot(page: Page, name: string) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

async function enforceProductionCsp(page: Page) {
  const policy = PUBLIC_APP_BASE_POLICY;
  const violations: string[] = [];
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } });
  });
  await page.addInitScript(() => {
    const win = window as Window & { __legalCspViolations?: string[] };
    win.__legalCspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      win.__legalCspViolations?.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on("pageerror", (error) => violations.push(error.message));
  return async () => {
    const domViolations = await page.evaluate(() => (window as Window & { __legalCspViolations?: string[] }).__legalCspViolations ?? []);
    expect(domViolations).toEqual([]);
    expect(violations).toEqual([]);
  };
}

const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("개인정보처리방침과 이용약관은 로그인 없이 CSP 위반 없이 열리고 운영자 정보가 채워져 있다", async ({ page, scenario }) => {
  const expectNoCspViolations = await enforceProductionCsp(page);
  scenario.publicMode.enable(null);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/privacy.html");
  await expect(page.getByRole("heading", { level: 1, name: "개인정보처리방침" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
  await expect(page.locator('[data-legal-field="effectiveDate"]')).toHaveText("2027-01-01");
  await expect(page.locator('[data-legal-field="operatorName"]')).toHaveText("박수철");
  await expect(page.locator('[data-legal-field="privacyOfficer"]')).toHaveText("박수철");
  await expect(page.locator('[data-legal-field="contactEmail"]')).toHaveAttribute("href", "mailto:blessp0319@gmail.com");
  await expect(page.locator('[data-legal-field="address"]')).toHaveText("준비 중");
  await expect(page.locator("[data-legal-pending]")).toBeHidden();
  await expect(page.getByText("출석 날짜", { exact: true })).toBeVisible();
  await expect(page.getByText(/누적 출석일 집계 및 계정 레벨 산정/)).toBeVisible();
  await expect(page.getByText(/출석 날짜.*즉시 삭제합니다/)).toBeVisible();
  await expect(page.getByText("커뮤니티 활동 정보")).toBeVisible();
  await expect(page.getByText(/닉네임, 레벨, 출석 일수, 게시글·댓글 수\(운영 추천 수 포함\)와 게시글·댓글·채팅 내용은 다른 이용자에게 공개됩니다/)).toBeVisible();
  await expect(page.getByText(/30일이 지나면 자동으로 삭제/)).toBeVisible();
  await expect(page.getByText(/탈퇴한 사용자/)).toBeVisible();
  await expect(page.getByText(/1년 동안 보관한 뒤 삭제/)).toBeVisible();
  await expect(page.getByText("Cloudflare, Inc.")).toBeVisible();
  await expect(page.getByText("Anthropic, PBC")).toBeVisible();
  await expect(page.getByRole("cell", { name: "로그인 메일 발송 업체(시작 전 이 표에 이름을 적습니다)" })).toBeVisible();
  await expect(page.getByText(/이메일 로그인 정보/)).toBeVisible();
  await expect(page.getByText(/해시 형태로 24시간 보관/)).toBeVisible();
  await expect(page.getByText(/10분 동안만 쓰고 지웁니다/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /만 14세 미만/ })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-privacy-1440.png");

  await page.goto("/terms.html");
  await expect(page.getByRole("heading", { level: 1, name: "이용약관" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
  await expect(page.locator('[data-legal-field="effectiveDate"]')).toHaveText("2027-01-01");
  await expect(page.locator('[data-legal-field="operatorName"]')).toHaveText("박수철");
  await expect(page.locator("[data-legal-pending]")).toBeHidden();
  await expect(page.getByRole("heading", { level: 2, name: "4. 커뮤니티(게시판·채팅)" })).toBeVisible();
  await expect(page.getByText(/이메일 주소 또는 Google·네이버 계정으로 로그인/)).toBeVisible();
  await expect(page.getByText(/신고가 3건 쌓인 게시글/)).toBeVisible();
  await expect(page.getByText(/가입 후 24시간/)).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "7. 투자 판단과 주문의 책임" })).toBeVisible();
  await expect(page.getByText(/다른 이용자의 게시물은 참고 자료/)).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-terms-1440.png");

  await page.goto("/terms.html#community");
  await expect(page.locator("h2#community")).toBeVisible();
  await expect(page.locator("h2#community")).toHaveText("4. 커뮤니티(게시판·채팅)");
  await expect(page.locator("h2#community")).toBeInViewport();
  await shot(page, "legal-terms-community-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/privacy.html");
  await expect(page.getByRole("heading", { level: 1, name: "개인정보처리방침" })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-privacy-390.png");

  await page.goto("/terms.html");
  await expect(page.getByRole("heading", { level: 1, name: "이용약관" })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-terms-390.png");

  await expectNoCspViolations();
});

test("legal-operator.json에 값이 채워지면 페이지에 반영되고 실패 시 오류 문구 없이 빈 칸 자리표시를 유지한다", async ({ page, scenario }) => {
  const expectNoCspViolations = await enforceProductionCsp(page);
  scenario.publicMode.enable(null);

  await page.route("**/legal-operator.json", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        operatorName: "예시 운영 주체",
        privacyOfficer: "홍길동",
        contactEmail: "privacy@example.test",
        address: "서울특별시 중구 예시로 1",
        effectiveDate: "2027-01-01",
      }),
    }),
  );

  await page.goto("/privacy.html");
  await expect(page.locator('[data-legal-field="effectiveDate"]')).toHaveText("2027-01-01");
  await expect(page.locator('[data-legal-field="operatorName"]')).toHaveText("예시 운영 주체");
  await expect(page.locator('[data-legal-field="privacyOfficer"]')).toHaveText("홍길동");
  await expect(page.locator('[data-legal-field="contactEmail"]')).toHaveAttribute("href", "mailto:privacy@example.test");
  await expect(page.locator('[data-legal-field="address"]')).toHaveText("서울특별시 중구 예시로 1");
  await expect(page.locator("[data-legal-pending]")).toBeHidden();

  await page.unroute("**/legal-operator.json");
  await page.route("**/legal-operator.json", (route) => route.fulfill({ status: 500, body: "unavailable" }));

  await page.goto("/terms.html");
  await expect(page.locator('[data-legal-field="operatorName"]')).toHaveText("준비 중");
  await expect(page.locator('[data-legal-field="contactEmail"]')).toHaveText("준비 중");
  await expect(page.locator("[data-legal-pending]")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  await expectNoCspViolations();
});

test("로그아웃 로그인 창과 모바일 시장 하단에서 이용약관·개인정보처리방침 링크와 동의 문구가 1440px·390px 모두 잘 맞는다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const desktopDialog = page.getByRole("dialog", { name: "로그인", exact: true });
  await expect(desktopDialog).toBeVisible();
  await expect(desktopDialog.getByText("계속하면 이용약관과 개인정보처리방침에 동의합니다.")).toBeVisible();
  await expect(desktopDialog.getByRole("link", { name: "이용약관" })).toHaveAttribute("href", "/terms.html");
  await expect(desktopDialog.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy.html");
  await shot(page, "legal-landing-login-1440.png");
  await page.keyboard.press("Escape");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/chart");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("logged-in-home")).toBeVisible();

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "로그인", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("계속하면 이용약관과 개인정보처리방침에 동의합니다.")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "이용약관" })).toHaveAttribute("href", "/terms.html");
  await expect(dialog.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy.html");
  await shot(page, "legal-landing-login-390.png");

  await page.keyboard.press("Escape");
  const footer = page.locator("footer.home-legal");
  await footer.scrollIntoViewIfNeeded();
  await expect(footer.getByRole("link", { name: "이용약관" })).toHaveAttribute("href", "/terms.html");
  await expect(footer.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy.html");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-landing-footer-390.png");
});

test("가입 중지와 가입 상한 로그인 실패 사유는 로그인 창을 열어 지정된 중립 문구를 보이고 URL 질의를 지운다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);

  for (const [reason, expected] of [
    ["signup_paused", SIGNUP_PAUSED_COPY],
    ["account_limit", ACCOUNT_LIMIT_COPY],
  ] as const) {
    await page.goto(`/?login=error&reason=${reason}`);
    const dialog = page.getByRole("dialog", { name: "로그인", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveText(expected);
    await expect(page).toHaveURL(/\/$/);
  }
});

test("공개 계정 메뉴에 약관·방침 링크와 네이버 연동 해제 안내가 있고 탈퇴 429는 중립 한도 문구를 보인다", async ({ page, scenario }) => {
  scenario.publicMode.enable(NAVER_SESSION);
  scenario.on(
    (url, request) => url.pathname === "/v1/account" && request.method() === "DELETE",
    () => ({
      status: 429,
      headers: { "Retry-After": "60" },
      body: { code: "rate_limited", message: RATE_LIMITED_COPY },
    }),
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await page.getByTestId("account-menu-button").click();
  await page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "계정 설정" }).click();

  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await expect(settings).toBeVisible();
  const legalSection = settings.getByRole("region", { name: "약관 및 정책" });
  await expect(legalSection.getByRole("link", { name: "이용약관" })).toHaveAttribute("href", "/terms.html");
  await expect(legalSection.getByRole("link", { name: "개인정보처리방침" })).toHaveAttribute("href", "/privacy.html");

  await settings.getByRole("button", { name: "계정 삭제…" }).click();
  const deleteRegion = settings.getByRole("alertdialog", { name: "계정을 삭제할까요?" });
  await expect(deleteRegion).toContainText("커뮤니티에 쓴 글·댓글·채팅은 지워지지 않고 ‘탈퇴한 사용자’로 표시됩니다. 지우려면 계정을 삭제하기 전에 직접 지우세요.");
  await expect(deleteRegion).toContainText("네이버 계정 설정에서 직접 해제할 수 있습니다");
  await deleteRegion.getByRole("textbox").fill("계정 삭제");
  await deleteRegion.getByRole("button", { name: "계정 삭제", exact: true }).click();
  await expect(deleteRegion.getByRole("alert")).toHaveText(RATE_LIMITED_COPY);
  await shot(page, "legal-account-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/market");
  await openPhoneMenuItem(page, "계정 · 설정");
  await page.locator("[data-phone-pane='me']").getByRole("button", { name: "계정 설정", exact: true }).click();
  await expect(settings.getByRole("region", { name: "약관 및 정책" }).getByRole("link", { name: "개인정보처리방침" })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await shot(page, "legal-account-390.png");
});
