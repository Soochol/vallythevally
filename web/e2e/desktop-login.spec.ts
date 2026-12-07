import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

interface DesktopStubState {
  calls: Array<{ command: string; args: Record<string, unknown> | undefined }>;
  resolveCurrent?: (value: unknown) => void;
  rejectCurrent?: (reason: unknown) => void;
}

type DesktopTestWindow = Window & {
  __TAURI_INTERNALS__?: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __DESKTOP_TEST__?: DesktopStubState;
};

async function installDesktopShellStub(page: Page) {
  await page.addInitScript(() => {
    const state: DesktopStubState = { calls: [] };
    const win = window as DesktopTestWindow;
    win.__DESKTOP_TEST__ = state;
    win.__TAURI_INTERNALS__ = {
      invoke(command: string, args?: Record<string, unknown>) {
        state.calls.push({ command, args });
        return new Promise((resolve, reject) => {
          state.resolveCurrent = resolve;
          state.rejectCurrent = reject;
        });
      },
    };
  });
}

const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

test("데스크톱 앱에서 Google·네이버 로그인 단추는 브라우저 이동 대신 begin_login 명령을 부른다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await installDesktopShellStub(page);
  await page.goto("/");

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "로그인" });
  await dialog.getByRole("button", { name: "Google로 로그인" }).click();

  await expect.poll(() => page.evaluate(() => (window as DesktopTestWindow).__DESKTOP_TEST__?.calls)).toEqual([
    { command: "begin_login", args: { provider: "google" } },
  ]);
  await expect(dialog.getByRole("button", { name: "Google로 로그인" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "네이버 로그인" })).toBeDisabled();
  await expect(dialog.getByRole("status")).toHaveText("기본 브라우저에서 Google 로그인을 진행합니다");
  expect(scenario.requests.map(pathOf).filter((path) => path.startsWith("/v1/session/") || path.startsWith("/api/account/"))).toEqual([]);
});

test("데스크톱 앱에서 begin_login이 거절되면 오류를 보이고 다시 로그인할 수 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await installDesktopShellStub(page);
  await page.goto("/");

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "로그인" });
  await dialog.getByRole("button", { name: "네이버 로그인" }).click();

  await expect.poll(() => page.evaluate(() => (window as DesktopTestWindow).__DESKTOP_TEST__?.calls)).toEqual([
    { command: "begin_login", args: { provider: "naver" } },
  ]);

  await page.evaluate(() => {
    (window as DesktopTestWindow).__DESKTOP_TEST__?.rejectCurrent?.("기본 브라우저를 열 수 없습니다");
  });

  await expect(dialog.getByRole("alert")).toHaveText("기본 브라우저를 열 수 없습니다");
  await expect(dialog.getByRole("button", { name: "Google로 로그인" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "네이버 로그인" })).toBeEnabled();
});

test("데스크톱 앱에서 begin_login이 넘겨주기 코드를 주면 /v1/app-login/finish로 세션을 마무리하고 작업 영역으로 간다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  const finishedBodies: unknown[] = [];
  scenario.on(
    (url, request) => url.pathname === "/v1/app-login/finish" && request.method() === "POST",
    (request) => {
      finishedBodies.push(request.postDataJSON());
      scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
      return { status: 200, body: {} };
    },
  );
  await installDesktopShellStub(page);
  await page.goto("/");

  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("dialog", { name: "로그인" }).getByRole("button", { name: "Google로 로그인" }).click();

  await expect.poll(() => page.evaluate(() => (window as DesktopTestWindow).__DESKTOP_TEST__?.calls.length ?? 0)).toBe(1);
  await page.evaluate(() => {
    (window as DesktopTestWindow).__DESKTOP_TEST__?.resolveCurrent?.({ code: "handoff-code-1", verifier: "pkce-verifier-1" });
  });

  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  expect(finishedBodies).toEqual([{ code: "handoff-code-1", verifier: "pkce-verifier-1" }]);
});
