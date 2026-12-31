import type { Page } from "@playwright/test";
import { CODE, marketLayout, PUBLIC_SESSION as DIRECT_SESSION, seedVaultKeys, showDirectMeta, test as directTest } from "./fixtures/direct-app";
import { seedHeatmapThemes, HEATMAP_TABLE } from "./fixtures/heatmap-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { expectVaultFitsContent, VAULT_ORIGIN, waitVaultFrame } from "./fixtures/vault";
import { cell, expect, test } from "./screener-harness";
import { openScreener, panel } from "./screener-page";
import { appContentSecurityPolicy, PUBLIC_APP_BASE_POLICY } from "../src/vault/headers";
import { openSystemSettings } from "./system-menu";

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

async function enforcePolicy(page: Page, shape: (policy: string) => string = (policy) => policy) {
  const policy = shape(PUBLIC_APP_BASE_POLICY);
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document" || route.request().url().startsWith(VAULT_ORIGIN)) return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": policy } });
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations?.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  const reported: string[] = [];
  page.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) reported.push(message.text()); });
  page.on("pageerror", (error) => { if (/content security policy|refused to/i.test(error.message)) reported.push(error.message); });
  return {
    async expectNoViolations() {
      expect(await page.evaluate(() => window.__cspViolations ?? [])).toEqual([]);
      expect(reported).toEqual([]);
    },
  };
}

test("읽은 정책이 비어 있지 않고 script-src는 넓지 않다", () => {
  const directives = PUBLIC_APP_BASE_POLICY.split(";").map((part) => part.trim());
  const script = directives.find((part) => part.startsWith("script-src"));
  const style = directives.find((part) => part.startsWith("style-src"));
  expect(script).toBe("script-src 'self' 'wasm-unsafe-eval'");
  expect(style).toBe("style-src 'self' 'unsafe-inline'");
});

test("붙인 정책이 실제로 적용돼 끼어든 인라인 스크립트를 막고 위반으로 센다", async ({ page, scenario }) => {
  await enforcePolicy(page);
  scenario.publicMode.enable(null);
  await page.goto("/chart");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = "window.__injected = true";
    document.head.append(script);
  });
  await expect.poll(() => page.evaluate(() => window.__cspViolations ?? [])).toEqual([expect.stringContaining("script-src")]);
  expect(await page.evaluate(() => "__injected" in window)).toBe(false);
});

test("로그인 전 데스크톱 홈은 정책 위반 없이 열린다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page);
  scenario.publicMode.enable(null);
  await page.goto("/chart");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "로그인", exact: true })).toBeVisible();
  await csp.expectNoViolations();
});

test("로그인 뒤 작업 공간과 시스템 설정은 정책 위반 없이 돈다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page);
  scenario.publicMode.enable(SESSION);
  await page.goto("/chart");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await openSystemSettings(page);
  await expect(page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: "단축키" })).toBeVisible();
  await csp.expectNoViolations();
});

test("조건검색 페이지는 정책 위반 없이 돈다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page);
  scenario.publicMode.enable(SESSION);
  await page.goto("/chart");
  await openScreener(page);
  await expect(panel(page)).toBeVisible();
  await csp.expectNoViolations();
});

test("히트맵 페이지는 정책 위반 없이 돈다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page);
  scenario.publicMode.enable(SESSION);
  seedHeatmapThemes(scenario, structuredClone(HEATMAP_TABLE));
  await page.goto("/heatmap?map=themes");
  await expect(page.getByRole("main", { name: "히트맵", exact: true }).locator('.hm-tile[data-code="005930"]')).toBeVisible();
  await csp.expectNoViolations();
});

test("여러 사용자 운영 앱 정책(실시간·금고 출처 추가)으로도 로그인 뒤 작업 공간이 위반 없이 돈다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page, (policy) => appContentSecurityPolicy(policy, "wss://rt.tikk.test", "https://vault.tikk.test"));
  scenario.publicMode.enable(SESSION);
  await page.goto("/chart");
  await expect(page.getByRole("complementary", { name: "관심종목" })).toBeVisible();
  await openSystemSettings(page);
  await expect(page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("tab", { name: "단축키" })).toBeVisible();
  await csp.expectNoViolations();
});

test("백테스트 페이지는 공개 CSP 아래에서 위반 없이 CodeMirror 편집기를 가로로 배치한다", async ({ page, scenario }) => {
  const csp = await enforcePolicy(page, (policy) => appContentSecurityPolicy(policy, "wss://rt.tikk.test", "https://vault.tikk.test"));
  scenario.publicMode.enable(SESSION);
  scenario.on("/api/backtest/run", () => ({ body: { kind: "invalid", diagnostics: [] } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/backtest");
  await page.getByRole("group", { name: "전략", exact: true }).getByRole("button", { name: "전략 코드" }).click();
  const editor = page.locator(".cm-editor");
  const gutters = editor.locator(".cm-gutters");
  const content = editor.locator(".cm-content");
  await expect(editor).toBeVisible();
  await expect(gutters).toBeVisible();
  await expect(content).toBeVisible();
  await expect(page.getByRole("button", { name: "서식 맞추기" })).toBeEnabled();
  await csp.expectNoViolations();
  const editorBox = await editor.boundingBox();
  const guttersBox = await gutters.boundingBox();
  const contentBox = await content.boundingBox();
  expect(editorBox).not.toBeNull();
  expect(guttersBox).not.toBeNull();
  expect(contentBox).not.toBeNull();
  expect(editorBox!.height).toBeGreaterThan(0);
  expect(editorBox!.width).toBeGreaterThan(guttersBox!.width);
  expect(guttersBox!.width).toBeGreaterThan(0);
  expect(contentBox!.width).toBeGreaterThan(guttersBox!.width);
  expect(contentBox!.x).toBeGreaterThanOrEqual(guttersBox!.x + guttersBox!.width - 1);
  expect(Math.abs(contentBox!.y - guttersBox!.y)).toBeLessThanOrEqual(2);
});

declare global {
  interface Window {
    __vaultMessages?: string[];
  }
}

const SEEDED_KEY = { label: "주계좌", appKey: "QZXK-csp-appkey-0001", appSecret: "WJVP-csp-secret-0001" };
const KEY_VALUES = [SEEDED_KEY.appKey, SEEDED_KEY.appSecret, SEEDED_KEY.appKey.slice(0, 4), SEEDED_KEY.appSecret.slice(0, 4)];
const PROBES = [
  { type: "export" },
  { type: "keys" },
  { type: "tokens" },
  { type: "status" },
  { type: "view", view: "reveal" },
  { type: "view", view: "add", reveal: true },
  { type: "view", view: "key" },
  { type: "view", view: "key", key: "x".repeat(43), broker: "kiwoom" },
  { type: "view", view: "list", theme: "red" },
  { type: "sync_seal", version: "1" },
  { type: "sync_open", blob: { ciphertext: "x".repeat(20_000) } },
  { type: "engine_hello", version: 0 },
  { type: "want_symbols", symbols: ["005930"] },
  { type: "set_key_disabled", id: "x".repeat(43), disabled: true },
];

directTest("금고 칸이 있는 설정 상세는 앱과 금고 정책 위반 없이 돌고 금고가 앱에 보낸 어떤 메시지에도 키 값이 없다", async ({ page, context, gateway, scenario }) => {
  const csp = await enforcePolicy(page, (policy) => appContentSecurityPolicy(policy, "wss://rt.tikk.test", VAULT_ORIGIN));
  await page.addInitScript((origin) => {
    if (window.top !== window) return;
    window.__vaultMessages = [];
    window.addEventListener("message", (event) => {
      if (event.origin === origin) window.__vaultMessages?.push(JSON.stringify(event.data));
    });
  }, VAULT_ORIGIN);
  scenario.publicMode.enable(DIRECT_SESSION);
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [SEEDED_KEY]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });

  await dialog.getByRole("button", { name: `${SEEDED_KEY.label} 키 교체 · 삭제` }).click();
  const keyFrame = await waitVaultFrame(dialog, "key");
  await expect(keyFrame.getByText("QZXK••••")).toBeVisible();
  await keyFrame.getByRole("button", { name: "새 키로 바꾸기" }).click();
  await expectVaultFitsContent(dialog);
  await dialog.getByRole("button", { name: "증권사 · 계좌로 돌아가기" }).click();
  await dialog.getByRole("button", { name: "계좌 연결" }).click();
  await dialog.getByRole("radio", { name: /^키움증권/ }).click();
  await waitVaultFrame(dialog, "add");
  await dialog.getByRole("button", { name: "증권사 · 계좌로 돌아가기" }).click();
  await page.getByTestId("direct-broker-links").getByRole("button", { name: /^다른 기기에서도 쓰기/ }).click();
  await dialog.getByRole("button", { name: "서버에 저장" }).click();
  await waitVaultFrame(dialog, "sync");
  await expectVaultFitsContent(dialog);

  const probed = await page.evaluate(async ({ origin, probes }) => {
    const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
    const answers: unknown[] = [];
    const listener = (event: MessageEvent) => {
      if (event.origin === origin && typeof (event.data as { id?: number }).id === "number" && (event.data as { id: number }).id >= 9000) answers.push(event.data);
    };
    window.addEventListener("message", listener);
    probes.forEach((probe, index) => iframe.contentWindow!.postMessage({ ...probe, id: 9000 + index }, origin));
    const deadline = Date.now() + 5_000;
    while (answers.length < probes.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    window.removeEventListener("message", listener);
    return answers.length;
  }, { origin: VAULT_ORIGIN, probes: PROBES });
  expect(probed).toBeGreaterThan(PROBES.length - 4);

  const messages = await page.evaluate(() => window.__vaultMessages ?? []);
  expect(messages.length).toBeGreaterThan(PROBES.length);
  for (const value of KEY_VALUES) {
    expect(messages.join("\n")).not.toContain(value);
    expect(await page.content()).not.toContain(value);
  }
  await csp.expectNoViolations();
});
