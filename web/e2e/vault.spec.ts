import type { FrameLocator, Page } from "@playwright/test";
import { BROKER_BROWSER_ARGS } from "./fixtures/broker-args";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, PUBLIC_SESSION, showDirectMeta } from "./fixtures/direct-app";
import { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { submitVaultPrompt, SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { ACCOUNT } from "./fixtures/vault-engine";
import { cell, expect, test as base } from "./harness";
import { openSystemSettings } from "./system-menu";

const SECRET = "SYNTH-SECRET-vault-e2e";
const APP_KEY = "SYNTH-APPKEY-vault-e2e";

const test = base.extend<{
  kiwoom: SyntheticKiwoom;
  audits: OrderAuditDesk;
  owners: KeyOwnerDesk;
  gateway: SyntheticGateway;
  sentBodies: Buffer[];
}>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    kiwoom.accounts = { [APP_KEY]: ACCOUNT };
    await use(kiwoom);
    await kiwoom.stop();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  owners: async ({ context }, use) => {
    await use(await KeyOwnerDesk.install(context));
  },
  gateway: async ({ context, scenario, kiwoom, audits, owners }, use) => {
    void owners;
    scenario.publicMode.enable(PUBLIC_SESSION);
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = {
      restUrl: kiwoom.restUrl,
      wsUrl: kiwoom.wsUrl,
      connectSources: `${kiwoom.connectSources} https://api.ipify.org`,
      auditUrl: audits.url,
    };
    await showDirectMeta(context, gateway);
    await use(gateway);
  },
  sentBodies: async ({ context }, use) => {
    const bodies: Buffer[] = [];
    context.on("request", (request) => {
      const body = request.postDataBuffer();
      if (body) bodies.push(body);
    });
    await use(bodies);
  },
});

test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } });

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="증권사 키 금고"]');

async function openBrokerSettings(page: Page) {
  await openSystemSettings(page);
  await expect(dialog(page)).toBeVisible();
  const tab = dialog(page).getByRole("tab", { name: /^증권사 · 계좌/ });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}

async function startDirectSettings(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openBrokerSettings(page);
}

async function openWizardKeysStep(page: Page) {
  await dialog(page).getByRole("button", { name: "계좌 연결" }).click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await expect(wizard).toBeVisible();
  if ((await wizard.getByRole("group", { name: "증권사 고르기" }).count()) > 0) {
    await wizard.getByRole("button", { name: /^키움증권/ }).click();
    await wizard.getByRole("button", { name: "다음" }).click();
  }
  if ((await wizard.getByLabel("포털에 이 IP를 등록했습니다").count()) > 0) {
    await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
    await wizard.getByRole("button", { name: "다음" }).click();
  } else {
    while ((await wizard.getByRole("group", { name: "키 입력" }).count()) === 0) {
      await wizard.getByRole("button", { name: "이전" }).click();
    }
  }
  return wizard;
}

async function saveKey(page: Page, label: string, appKey = APP_KEY, secret = SECRET) {
  const wizard = await openWizardKeysStep(page);
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill(label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(appKey);
  await frame.getByLabel("시크릿").fill(secret);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`키움 · ${label}`)).toBeVisible();
  await wizard.getByRole("button", { name: "나중에 하기" }).click();
  await expect(wizard).toHaveCount(0);
  await openBrokerSettings(page);
  await expect(page.getByTestId("direct-key-row").filter({ hasText: label })).toBeVisible();
}

async function openSyncDialog(page: Page) {
  await page.getByRole("button", { name: "증권사 · 계좌 더 보기" }).click();
  await page.getByRole("menuitem", { name: "다른 기기에서도 쓰기" }).click();
  await expect(page.getByRole("heading", { name: "다른 기기에서도 쓰기" })).toBeVisible();
}

async function iframeMetrics(page: Page) {
  return page.locator('iframe[title="증권사 키 금고"]').evaluate((node) => ({
    src: node.getAttribute("src"),
    display: getComputedStyle(node).display,
    height: node.parentElement!.getBoundingClientRect().height,
  }));
}

async function waitVaultFrameStable(page: Page) {
  await expect(page.locator('iframe[title="증권사 키 금고"]')).toBeVisible();
  await expect.poll(async () => (await iframeMetrics(page)).height).toBeGreaterThanOrEqual(280);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await vault(page).locator(":root").evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test("금고에 저장한 키는 게이트웨이 요청과 네트워크 원문 유출 없이 직결 연결된다", async ({ page, gateway, sentBodies }) => {
  await startDirectSettings(page);
  const wizard = await openWizardKeysStep(page);
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill("주계좌");
  await frame.getByRole("textbox", { name: "앱키" }).fill(APP_KEY);
  await frame.getByLabel("시크릿").fill(SECRET);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(wizard.getByRole("button", { name: "완료" })).toBeVisible();
  await wizard.getByRole("button", { name: "완료" }).click();
  await expect(wizard).toHaveCount(0);

  expect(gateway.gatewayRequests).toEqual([]);
  expect(gateway.received).toEqual([]);
  for (const body of sentBodies) {
    for (const secret of [SECRET, APP_KEY]) expect(body.toString("latin1")).not.toContain(secret);
  }
});

test("앱 화면의 스크립트는 금고의 입력 값과 저장소를 읽지 못하고, 금고는 키를 돌려주는 명령을 받지 않는다", async ({ page, gateway }) => {
  expect(gateway.received).toEqual([]);
  await startDirectSettings(page);
  await openWizardKeysStep(page);
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill("보조");
  await frame.getByRole("textbox", { name: "앱키" }).fill(APP_KEY);
  await frame.getByLabel("시크릿").fill(SECRET);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText("키움 · 보조")).toBeVisible();
  await frame.getByRole("button", { name: "키 하나 더 추가" }).click();
  await frame.getByLabel("시크릿").fill("SYNTH-SECRET-typed-only");

  const reach = await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
    let documentRead = "read";
    try {
      void frame.contentWindow!.document.body.innerHTML;
    } catch (error) {
      documentRead = (error as Error).name;
    }
    return { documentRead, contentDocument: frame.contentDocument === null };
  });
  expect(reach).toEqual({ documentRead: "SecurityError", contentDocument: true });
  const appDatabases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
  expect(appDatabases).not.toContain("tikk-vault");
  const vaultFrame = page.frames().find((frame) => frame.url().startsWith(VAULT_ORIGIN))!;
  expect(await vaultFrame.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).toContain("tikk-vault");

  const replies = await page.evaluate(
    async ({ origin }) => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
      const answers: unknown[] = [];
      const listener = (event: MessageEvent) => {
        if (event.origin === origin && (event.data as { id?: number }).id !== undefined && (event.data as { id: number }).id >= 900) answers.push(event.data);
      };
      window.addEventListener("message", listener);
      for (const [index, type] of ["export", "keys", "tokens", "connect", "lease", "status"].entries()) {
        frame.contentWindow!.postMessage({ type, id: 900 + index }, origin);
      }
      const deadline = Date.now() + 5_000;
      while (answers.length < 6 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      window.removeEventListener("message", listener);
      return answers;
    },
    { origin: VAULT_ORIGIN },
  );
  expect(replies).toEqual([
    { type: "failed", id: 900, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 901, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 902, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 903, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 904, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "result", id: 905, status: { keys: 1, brokers: [], connected: false } },
  ]);
  expect(JSON.stringify(replies)).not.toContain("SYNTH-");
});

test("금고에서 키를 지워도 모으기 임대 칸은 없고 빈 연결 상태로 돌아간다", async ({ page, gateway }) => {
  await startDirectSettings(page);
  await saveKey(page, "주계좌");
  await expect(page.getByTestId("accumulate-lease")).toHaveCount(0);
  await page.getByRole("button", { name: "주계좌 더 보기" }).click();
  await page.getByRole("menuitem", { name: "키 교체 · 삭제" }).click();
  await vault(page).getByRole("button", { name: "삭제" }).click();
  await page.getByRole("dialog", { name: "키 교체 · 삭제" }).getByRole("button", { name: "닫기" }).click();
  await expect(page.getByRole("button", { name: "계좌 연결" })).toBeVisible();
  expect(gateway.gatewayRequests).toEqual([]);
});

test("키 암호화 서버 저장은 금고 창에서 받은 비밀번호로 암호화한 묶음만 올리고, 틀린 비밀번호는 서버에 묻지 않고 실패한다", async ({ page, gateway, sentBodies }) => {
  const password = "합성-동기화-비밀번호-하늘";
  gateway.otherDeviceDownloadAtMs = Date.parse("2026-12-01T09:00:00+09:00");
  await startDirectSettings(page);
  await saveKey(page, "주계좌");
  await openSyncDialog(page);
  const sync = page.getByTestId("vault-sync");
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  await expect(frame.getByRole("heading", { name: "키 암호화 서버 저장" })).toBeVisible();
  await expect(frame.getByText("비밀번호를 잊으면 서버에서도 복구할 수 없으며, 금고를 초기화하고 증권사 키를 다시 입력해야 합니다.")).toBeVisible();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill("짧은비번");
  await frame.getByLabel("동기화 비밀번호 확인").fill("짧은비번");
  await waitVaultFrameStable(page);
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(frame.getByRole("alert")).toContainText("10자");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await submitVaultPrompt(frame, "암호화해 올리기");
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");
  await expect(sync.getByTestId("vault-sync-other-device")).toContainText("암호화된 키를 불러왔습니다.");
  const puts = gateway.blobRequests.filter((request) => request.method === "PUT");
  expect(puts).toHaveLength(1);
  expect(JSON.parse(puts[0]!.body)).toMatchObject({ readVersion: 0, blob: { format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600000 } } });
  const everything = Buffer.concat(sentBodies).toString("utf8");
  expect(everything).not.toContain(password);
  expect(gateway.blobRequests.map((request) => request.body).join("")).not.toMatch(/SYNTH-SECRET|SYNTH-APPKEY/);

  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await expect(frame.getByRole("heading", { name: "저장된 키 불러오기" })).toBeVisible();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(`${password}-틀림`);
  await submitVaultPrompt(frame, "풀어서 되살리기");
  await expect(sync.getByRole("alert")).toContainText("비밀번호가 맞지 않습니다");
  const afterWrong = gateway.blobRequests.length;
  expect(gateway.blobRequests.at(-1)!.method).toBe("GET");

  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await expect(frame.getByRole("heading", { name: "저장된 키 불러오기" })).toBeVisible();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await submitVaultPrompt(frame, "풀어서 되살리기");
  await expect(frame.getByRole("heading", { name: "저장된 키 불러오기" })).toBeHidden();
  expect(gateway.blobRequests.slice(afterWrong).map((request) => request.method)).toEqual(["GET"]);

  await sync.getByRole("button", { name: "서버 저장 삭제" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  expect(gateway.blob).toBeNull();
});

test("다른 창에서 마지막 키가 지워지면 동기화 대화상자가 닫히고 빈 금고의 sync_seal은 no_keys로 거절된다", async ({ page, context, gateway }) => {
  await startDirectSettings(page);
  await saveKey(page, "주계좌");
  await openSyncDialog(page);
  const sync = page.getByTestId("vault-sync");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  await expect(vault(page).getByLabel("동기화 비밀번호", { exact: true })).toBeVisible();

  const other = await context.newPage();
  await startDirectSettings(other);
  await other.getByRole("button", { name: "주계좌 더 보기" }).click();
  await other.getByRole("menuitem", { name: "키 교체 · 삭제" }).click();
  await vault(other).getByRole("button", { name: "삭제" }).click();
  await expect(vault(other).getByRole("button", { name: "삭제" })).toHaveCount(0);
  await other.close();

  await expect(page.getByTestId("vault-sync")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "계좌 연결" })).toBeVisible();

  await openWizardKeysStep(page);
  const reply = await page.evaluate(
    async ({ origin }) => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
      return new Promise<unknown>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.origin === origin && (event.data as { id?: number }).id === 801) {
            window.removeEventListener("message", listener);
            resolve(event.data);
          }
        };
        window.addEventListener("message", listener);
        iframe.contentWindow!.postMessage({ type: "sync_seal", id: 801, account: "acc", version: 1 }, origin);
      });
    },
    { origin: VAULT_ORIGIN },
  );
  expect(reply).toMatchObject({ type: "failed", id: 801, code: "no_keys" });
  expect(gateway.blobRequests.filter((request) => request.method === "PUT")).toHaveLength(0);
});

test("마법사의 금고 view 명령과 형식 경고·이름표 떼기·기본 별칭 저장이 동작한다", async ({ page, gateway }) => {
  void gateway;
  await startDirectSettings(page);
  await openWizardKeysStep(page);
  const frame = vault(page);

  await page.evaluate(
    async ({ origin }) => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
      await new Promise<void>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.origin === origin && (event.data as { id?: number }).id === 700) {
            window.removeEventListener("message", listener);
            resolve();
          }
        };
        window.addEventListener("message", listener);
        iframe.contentWindow!.postMessage({ type: "view", view: "list", id: 700 }, origin);
      });
    },
    { origin: VAULT_ORIGIN },
  );
  await expect(frame.locator("#vault")).toHaveAttribute("data-view", "list");
  await expect(frame.getByRole("heading", { name: "증권사 키 금고" })).toBeVisible();

  await page.evaluate(
    async ({ origin }) => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[title="증권사 키 금고"]')!;
      await new Promise<void>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.origin === origin && (event.data as { id?: number }).id === 701) {
            window.removeEventListener("message", listener);
            resolve();
          }
        };
        window.addEventListener("message", listener);
        iframe.contentWindow!.postMessage({ type: "view", view: "keys", broker: "kiwoom", id: 701 }, origin);
      });
    },
    { origin: VAULT_ORIGIN },
  );
  await expect(frame.locator("#vault")).toHaveAttribute("data-view", "keys");
  await expect(frame.getByRole("heading", { name: "증권사 키 금고" })).toBeHidden();
  await frame.getByRole("textbox", { name: "앱키" }).fill(`appkey: ${APP_KEY}`);
  await expect(frame.getByText("이름표(appkey: 등)가 함께 붙었습니다. 값만 남기세요")).toBeVisible();
  await frame.getByRole("button", { name: "이름표 떼기" }).click();
  await expect(frame.getByRole("textbox", { name: "앱키" })).toHaveValue(APP_KEY);
  await frame.getByLabel("시크릿").fill(SECRET);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByRole("button", { name: "삭제" })).toBeVisible();

  await expect(frame.getByRole("textbox", { name: "앱키" })).toBeHidden();
  await frame.getByRole("button", { name: "키 교체" }).click();
  await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-KEY-REPLACED-2");
  await frame.getByLabel("시크릿").fill("SYNTH-SECRET-REPLACED-2");
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText("SYNT••••")).toBeVisible();
  await frame.getByRole("button", { name: "삭제" }).click();
  await expect(frame.getByRole("button", { name: "삭제" })).toHaveCount(0);
});

test("저장된 키 불러오기 화면에서 비밀번호 분실 초기화를 누르면 reset_requested를 돌려준다", async ({ page, gateway }) => {
  const password = "합성-동기화-비밀번호-노을";
  await startDirectSettings(page);
  await saveKey(page, "주계좌");
  await openSyncDialog(page);
  const sync = page.getByTestId("vault-sync");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await submitVaultPrompt(frame, "암호화해 올리기");
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");

  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await expect(frame.getByRole("heading", { name: "저장된 키 불러오기" })).toBeVisible();
  await waitVaultFrameStable(page);
  const forgot = frame.getByRole("button", { name: /서버 저장 초기화/ });
  await forgot.scrollIntoViewIfNeeded();
  await forgot.click();
  const resetDialog = page.getByRole("alertdialog", { name: "서버 저장을 초기화합니다" });
  await expect(resetDialog).toBeVisible();
  await expect(resetDialog).toContainText("남는 것");
  await expect(resetDialog).toContainText("사라지는 것");
  await resetDialog.getByRole("button", { name: "서버 저장 초기화" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  expect(gateway.blob).toBeNull();
});

test("웹 변형 금고 헤더는 127.0.0.1 연결을 CSP로 막고, 앱 전용 금고 헤더(/app/vault.html)는 합성 다리에 닿는다", async ({ page, context, scenario, gateway }) => {
  void gateway;
  scenario.on((url) => url.pathname === "/v1/orders/ledger", () => ({ status: 200, body: { version: 1, open: [], claimed: [], results: [] } }));
  scenario.on((url) => url.pathname === "/v1/accumulate/runs", () => ({ status: 200, body: [] }));
  scenario.on((url) => url.pathname === "/v1/documents/accumulate_rules", () => ({ status: 200, body: [] }));
  const bridgePort = 43210;
  const hits: Array<{ method: string; path: string; origin: string | undefined; ticket: string | undefined }> = [];
  await context.route(`http://127.0.0.1:${bridgePort}/**`, async (route) => {
    const req = route.request();
    const cors = {
      "access-control-allow-origin": VAULT_ORIGIN,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, x-tikk-bridge-ticket",
      "access-control-allow-private-network": "true",
      vary: "Origin",
    };
    if (req.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    hits.push({
      method: req.method(),
      path: new URL(req.url()).pathname,
      origin: req.headers().origin,
      ticket: req.headers()["x-tikk-bridge-ticket"],
    });
    await route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ ok: true }) });
  });

  await startDirectSettings(page);
  await openWizardKeysStep(page);
  await expect.poll(() => iframeMetrics(page)).toMatchObject({ src: `${VAULT_ORIGIN}/vault.html` });
  const webVaultFrame = page.frames().find((frame) => frame.url().startsWith(`${VAULT_ORIGIN}/vault.html`))!;
  const webResult = await webVaultFrame.evaluate(async (port: number) => {
    const violation = new Promise<string>((resolve) => {
      document.addEventListener(
        "securitypolicyviolation",
        (event) => resolve(event.effectiveDirective || event.violatedDirective),
        { once: true },
      );
    });
    let ok = false;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/kis/real/rest/oauth2/tokenP`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tikk-bridge-ticket": "SYNTH-TICKET" },
        body: "{}",
      });
      ok = res.ok;
    } catch {
      ok = false;
    }
    return { ok, directive: await violation };
  }, bridgePort);
  expect(webResult).toEqual({ ok: false, directive: "connect-src" });
  expect(hits).toEqual([]);

  const appPage = await context.newPage();
  await appPage.addInitScript(() => {
    (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> }).__TAURI_INTERNALS__ = {};
  });
  await appPage.setViewportSize({ width: 1440, height: 900 });
  await appPage.goto("/");
  await expect(cell(appPage)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(appPage);
  const settingsTab = dialog(appPage).getByRole("tab", { name: /^증권사 · 계좌/ });
  const connectAccount = dialog(appPage).getByRole("button", { name: "계좌 연결" });
  await expect(settingsTab.or(connectAccount).first()).toBeVisible();
  if ((await connectAccount.count()) === 0) await settingsTab.click();
  await connectAccount.click();
  await expect.poll(() => iframeMetrics(appPage)).toMatchObject({ src: `${VAULT_ORIGIN}/app/vault.html` });
  const appVaultFrame = appPage.frames().find((frame) => frame.url().startsWith(`${VAULT_ORIGIN}/app/vault.html`))!;
  const appResult = await appVaultFrame.evaluate(async (port: number) => {
    const violations: string[] = [];
    const onViolation = (event: SecurityPolicyViolationEvent) => violations.push(event.violatedDirective);
    document.addEventListener("securitypolicyviolation", onViolation);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/kis/real/rest/oauth2/tokenP`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tikk-bridge-ticket": "SYNTH-TICKET" },
        body: "{}",
      });
      return { ok: res.ok, status: res.status, violations };
    } finally {
      document.removeEventListener("securitypolicyviolation", onViolation);
    }
  }, bridgePort);
  expect(appResult).toEqual({ ok: true, status: 200, violations: [] });
  expect(hits).toEqual([
    {
      method: "POST",
      path: "/kis/real/rest/oauth2/tokenP",
      origin: VAULT_ORIGIN,
      ticket: "SYNTH-TICKET",
    },
  ]);
  await appPage.close();
});
