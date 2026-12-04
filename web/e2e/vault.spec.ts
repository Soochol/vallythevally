import type { FrameLocator, Page } from "@playwright/test";
import { GATEWAY_ORIGIN, SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { cell, expect, test as base } from "./harness";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const SECRET = "SYNTH-SECRET-vault-e2e";
const APP_KEY = "SYNTH-APPKEY-vault-e2e";

const test = base.extend<{ gateway: SyntheticGateway; sentBodies: Buffer[] }>({
  gateway: async ({ context, scenario }, use) => {
    void scenario;
    await use(await SyntheticGateway.install(context, APP_ORIGIN));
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

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const vault = (page: Page): FrameLocator => page.frameLocator('iframe[title="증권사 키 금고"]');
const connectStatus = (page: Page) => page.getByTestId("key-connect-status");

async function openKeyConnect(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.getByRole("button", { name: "시스템 설정", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  if ((await page.getByTestId("key-connect").count()) === 0) await dialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await expect(connectStatus(page)).toHaveText("저장된 키 없음");
}

async function saveKey(page: Page, label: string, appKey = APP_KEY, secret = SECRET) {
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "키 이름" }).fill(label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(appKey);
  await frame.getByLabel("시크릿").fill(secret);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`키움 · ${label}`)).toBeVisible();
}

test("금고에 넣은 키는 봉투로만 게이트웨이에 가고, 새 토큰은 금고로 돌아와 다음 연결에 쓰인다", async ({ page, gateway, sentBodies }) => {
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  await page.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(connectStatus(page)).toHaveText("연결됨 · 키움");

  expect(gateway.received).toHaveLength(1);
  const [first] = gateway.received;
  expect(first!.origin).toBe(VAULT_ORIGIN);
  expect(gateway.sessionOrigins.filter((origin) => origin !== undefined)).toEqual([VAULT_ORIGIN]);
  expect(first!.bundle.keys).toEqual([{ broker: "kiwoom", label: "주계좌", appKey: APP_KEY, appSecret: SECRET }]);
  expect(first!.bundle.tokens).toEqual([]);
  expect(first!.body.length).toBeGreaterThan(105);

  await page.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect.poll(() => gateway.received.length).toBe(2);
  expect(gateway.received[1]!.bundle.tokens.map((token) => token.accessToken)).toEqual(["SYNTH-TOKEN-1-0"]);

  for (const body of sentBodies) for (const secret of [SECRET, APP_KEY, "SYNTH-TOKEN"]) expect(body.toString("latin1")).not.toContain(secret);
  expect(sentBodies.length).toBeGreaterThanOrEqual(2);
});

test("앱 화면의 스크립트는 금고의 입력 값과 저장소를 읽지 못하고, 금고는 키를 돌려주는 명령을 받지 않는다", async ({ page, gateway }) => {
  expect(gateway.received).toEqual([]);
  await openKeyConnect(page);
  await saveKey(page, "보조");
  await vault(page).getByLabel("시크릿").fill("SYNTH-SECRET-typed-only");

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
      for (const [index, type] of ["export", "keys", "tokens", "status"].entries()) frame.contentWindow!.postMessage({ type, id: 900 + index }, origin);
      const deadline = Date.now() + 5_000;
      while (answers.length < 4 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
      window.removeEventListener("message", listener);
      return answers;
    },
    { origin: VAULT_ORIGIN },
  );
  expect(replies).toEqual([
    { type: "failed", id: 900, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 901, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "failed", id: 902, code: "unknown_command", status: { keys: 1, brokers: [], connected: false } },
    { type: "result", id: 903, status: { keys: 1, brokers: [], connected: false } },
  ]);
  expect(JSON.stringify(replies)).not.toContain("SYNTH-");
});

test("다른 곳에서 쓰는 키면 게이트웨이의 거절을 알린다", async ({ page, gateway }) => {
  gateway.refuseWith = { status: 409, code: "key_in_use" };
  await openKeyConnect(page);
  await saveKey(page, "공용");
  await page.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(page.getByRole("alert")).toHaveText("이 키는 다른 곳에서 쓰고 있습니다.");
  await expect(connectStatus(page)).toHaveText("저장된 키 1개 · 연결 안 됨");
  expect(gateway.received[0]!.ticket.split(".")).toHaveLength(2);
});

test("앱 화면이 다른 계정의 입장권을 넘기면 금고는 키를 보내지 않는다", async ({ page, gateway }) => {
  gateway.ticketAccount = 2;
  await openKeyConnect(page);
  await saveKey(page, "남의 계정");
  await page.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(page.getByRole("alert")).toHaveText("로그인한 계정과 다른 계정으로 온 요청이라 금고가 키를 보내지 않았습니다.");
  expect(gateway.received).toEqual([]);
  expect(gateway.bodies).toEqual([]);
});

test("모으기 임대를 켜면 금고가 키와 주문 허용을 임대 키 봉투로 봉해 api에 맡기고, 끄면 지운다", async ({ page, gateway, sentBodies }) => {
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  const lease = page.getByTestId("accumulate-lease");
  await expect(lease.getByTestId("accumulate-lease-status")).toHaveText("꺼짐");
  await lease.getByLabel("임대 기간").selectOption("7");
  await lease.getByRole("button", { name: "임대 켜기" }).click();
  await expect(lease.getByTestId("accumulate-lease-status")).toContainText("까지 켜짐");
  expect(gateway.leases).toHaveLength(1);
  expect(gateway.leases[0]!.bundle).toEqual({ keys: [{ broker: "kiwoom", label: "주계좌", appKey: APP_KEY, appSecret: SECRET }], orderAllowed: true });
  expect(gateway.received).toHaveLength(0);
  for (const body of sentBodies) for (const secret of [SECRET, APP_KEY]) expect(body.toString("latin1")).not.toContain(secret);
  await lease.getByRole("button", { name: "임대 끄기" }).click();
  await expect(lease.getByTestId("accumulate-lease-status")).toHaveText("꺼짐");
});

test("금고에서 키를 지우면 앱이 모으기 임대를 끈다", async ({ page, gateway }) => {
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  const lease = page.getByTestId("accumulate-lease");
  await lease.getByRole("button", { name: "임대 켜기" }).click();
  await expect(lease.getByTestId("accumulate-lease-status")).toContainText("까지 켜짐");
  await vault(page).getByRole("button", { name: "삭제" }).click();
  await expect(lease.getByTestId("accumulate-lease-status")).toHaveText("꺼짐");
  expect(gateway.leases).toHaveLength(1);
});

test("키 암호화 서버 저장은 금고 창에서 받은 비밀번호로 암호화한 묶음만 올리고, 틀린 비밀번호는 서버에 묻지 않고 실패한다", async ({ page, gateway, sentBodies }) => {
  const password = "합성-동기화-비밀번호-하늘";
  gateway.otherDeviceDownloadAtMs = Date.parse("2026-12-01T09:00:00+09:00");
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  const sync = page.getByTestId("vault-sync");
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  await expect(frame.getByRole("heading", { name: "키 암호화 서버 저장" })).toBeVisible();
  await expect(frame.getByText("비밀번호를 잊으면 서버에서도 복구할 수 없으며, 금고를 초기화하고 증권사 키를 다시 입력해야 합니다.")).toBeVisible();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill("짧은비번");
  await frame.getByLabel("동기화 비밀번호 확인").fill("짧은비번");
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(frame.getByRole("alert")).toContainText("10자");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");
  await expect(sync.getByTestId("vault-sync-other-device")).toContainText("암호화된 키를 불러왔습니다.");
  const puts = gateway.blobRequests.filter((request) => request.method === "PUT");
  expect(puts).toHaveLength(1);
  expect(JSON.parse(puts[0]!.body)).toMatchObject({ readVersion: 0, blob: { format: 1, version: 1, kdf: { kind: "pbkdf2_sha256", iterations: 600000 } } });
  const everything = Buffer.concat(sentBodies).toString("utf8");
  expect(everything).not.toContain(password);
  expect(gateway.blobRequests.map((request) => request.body).join("")).not.toMatch(/SYNTH-SECRET|SYNTH-APPKEY/);

  await frame.getByRole("button", { name: "삭제" }).click();
  await expect(connectStatus(page)).toHaveText("저장된 키 없음");
  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await expect(frame.getByRole("heading", { name: "저장된 키 불러오기" })).toBeVisible();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(`${password}-틀림`);
  await frame.getByRole("button", { name: "풀어서 되살리기" }).click();
  await expect(sync.getByRole("alert")).toContainText("비밀번호가 맞지 않습니다");
  const afterWrong = gateway.blobRequests.length;
  expect(gateway.blobRequests.at(-1)!.method).toBe("GET");

  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByRole("button", { name: "풀어서 되살리기" }).click();
  await expect(frame.getByText("키움 · 주계좌")).toBeVisible();
  await expect(connectStatus(page)).toHaveText("저장된 키 1개 · 연결 안 됨");
  expect(gateway.blobRequests.slice(afterWrong).map((request) => request.method)).toEqual(["GET"]);

  await sync.getByRole("button", { name: "서버 저장 삭제" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  expect(gateway.blob).toBeNull();
});

test("비밀번호 창이 열린 동안 지운 키는 암호화해 올리지 않는다", async ({ page, gateway }) => {
  const password = "합성-동기화-비밀번호-바다";
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  const sync = page.getByTestId("vault-sync");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  await expect(frame.getByLabel("동기화 비밀번호", { exact: true })).toBeVisible();
  await frame.getByRole("button", { name: "삭제" }).click();
  await expect(connectStatus(page)).toHaveText("저장된 키 없음");
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(sync.getByRole("alert")).toContainText("금고에 저장된 키가 없습니다");
  expect(gateway.blobRequests.filter((request) => request.method === "PUT")).toHaveLength(0);
});

test("금고 view 명령과 형식 경고·이름표 떼기·기본 별칭 저장이 동작한다", async ({ page, gateway }) => {
  void gateway;
  await openKeyConnect(page);
  const frame = vault(page);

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
        iframe.contentWindow!.postMessage({ type: "view", view: "keys", id: 701 }, origin);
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
  await expect(connectStatus(page)).toHaveText("저장된 키 1개 · 연결 안 됨");
  await expect(frame.getByRole("button", { name: "삭제" })).toBeVisible();

  await frame.getByRole("textbox", { name: "앱키" }).fill("SYNTH-KEY-REPLACED-2");
  await frame.getByLabel("시크릿").fill("SYNTH-SECRET-REPLACED-2");
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(connectStatus(page)).toHaveText("저장된 키 1개 · 연결 안 됨");
  await expect(frame.getByText("SYNT••••")).toBeVisible();
  await frame.getByRole("button", { name: "삭제" }).click();
  await expect(connectStatus(page)).toHaveText("저장된 키 없음");
});

test("저장된 키 불러오기 화면에서 비밀번호 분실 초기화를 누르면 reset_requested를 돌려주고, 게이트웨이 refusal 상세를 구분해 알린다", async ({ page, context, gateway }) => {
  const password = "합성-동기화-비밀번호-노을";
  await openKeyConnect(page);
  await saveKey(page, "주계좌");
  const sync = page.getByTestId("vault-sync");
  await sync.getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");

  await sync.getByRole("button", { name: "이 기기로 불러오기" }).click();
  await frame.getByRole("button", { name: /서버 저장 초기화/ }).click();
  const resetDialog = page.getByRole("alertdialog", { name: "서버 저장을 초기화합니다" });
  await expect(resetDialog).toBeVisible();
  await expect(resetDialog).toContainText("남는 것");
  await expect(resetDialog).toContainText("사라지는 것");
  await resetDialog.getByRole("button", { name: "서버 저장 초기화" }).click();
  await expect(sync.getByTestId("vault-sync-status")).toHaveText("미사용");
  expect(gateway.blob).toBeNull();

  await context.route(`${GATEWAY_ORIGIN}/v1/keys`, (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": VAULT_ORIGIN,
          "access-control-allow-methods": "POST",
          "access-control-allow-headers": "authorization, content-type",
          vary: "Origin",
        },
      });
    }
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ code: "auth_blocked", refusal: "ip_not_registered" }),
      headers: { "access-control-allow-origin": VAULT_ORIGIN, vary: "Origin" },
    });
  });

  await page.getByRole("button", { name: "게이트웨이에 연결" }).click();
  await expect(page.getByRole("alert").first()).toContainText("8050");
  expect(gateway.received).toHaveLength(0);
});
