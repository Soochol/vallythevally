import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { vaultContentSecurityPolicy, vaultWorkerContentSecurityPolicy } from "../src/vault/headers";
import { SyntheticKisBridge } from "./fixtures/kis-bridge";
import { SyntheticSocket } from "./fixtures/kiwoom-direct/synthetic";
import { VAULT_ORIGIN } from "./fixtures/vault";
import { ENGINE_VERSION } from "./fixtures/vault-engine";
import { expect, test as base } from "./harness";

const DESKTOP_VERSION = "0.1.0";
const DESKTOP_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 TikkDesktop/${DESKTOP_VERSION}`;
const DESKTOP_UA_PATTERN = /(^|\s)TikkDesktop\/[0-9A-Za-z._-]+(\s|$)/;
const HTTPS_APP_ORIGIN = "https://app.tikk.test";
const STATIC_DIR = path.resolve(process.env.VALLY_E2E_STATIC_DIR ?? "dist");
const DESKTOP_BIN = path.resolve(process.env.VALLY_KIS_BRIDGE_BIN ?? "../desktop/src-tauri/target/debug/tikk-desktop");
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
};

const KIS_KEY_PRIMARY = {
  label: "한투 대리 주계좌",
  appKey: "SURROGATE-KIS-APPKEY-01",
  appSecret: "SURROGATE-KIS-SECRET-01",
  accountNo: "50112233-01",
  htsId: "surrogate01",
};

const KIS_KEY_SECOND = {
  label: "한투 대리 보조계좌",
  appKey: "SURROGATE-KIS-APPKEY-02",
  appSecret: "SURROGATE-KIS-SECRET-02",
  accountNo: "50112233-02",
  htsId: "surrogate02",
};

interface UpstreamRestHit {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
}

class SyntheticKisUpstream {
  readonly restHits: UpstreamRestHit[] = [];
  readonly sockets: SyntheticSocket[] = [];
  private readonly server: Server;

  private constructor(
    server: Server,
    readonly port: number,
  ) {
    this.server = server;
  }

  static async start(): Promise<SyntheticKisUpstream> {
    let instance!: SyntheticKisUpstream;
    const server = createServer((req, res) => {
      void instance.handleHttp(req, res);
    });
    server.on("upgrade", (req, socket) => instance.handleUpgrade(req, socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    instance = new SyntheticKisUpstream(server, port);
    return instance;
  }

  get restUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.port}/ws`;
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.close();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private handleUpgrade(req: IncomingMessage, connection: Duplex): void {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      connection.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(key + WEBSOCKET_GUID).digest("base64");
    connection.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const socket = new SyntheticSocket(connection, this.sockets.length, (sock, message) => {
      const input = (message.body as { input?: { tr_id?: string; tr_key?: string } } | undefined)?.input;
      if (input?.tr_id === "H0STCNI0" && input.tr_key) {
        sock.send(
          JSON.stringify({
            header: { tr_id: "H0STCNI0", tr_key: input.tr_key },
            body: {
              rt_cd: "0",
              msg_cd: "OPSP0000",
              output: { key: "SURROGATE-NOTICE-KEY-0123456789ab", iv: "SURROGATE-IV-000" },
            },
          }),
        );
      }
    });
    this.sockets.push(socket);
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${this.port}`);
    for await (const _chunk of req) {
      void _chunk;
    }
    this.restHits.push({ method: req.method ?? "GET", path: url.pathname, headers: { ...req.headers } });
    const reply = upstreamReply(url.pathname);
    res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
    res.end(reply.body);
  }
}

function upstreamReply(pathname: string): { status: number; body: string; headers: Record<string, string> } {
  switch (pathname) {
    case "/oauth2/tokenP":
      return { status: 200, body: JSON.stringify({ access_token: "SURROGATE-TOKEN-01", expires_in: 3600 }), headers: {} };
    case "/oauth2/Approval":
      return { status: 200, body: JSON.stringify({ approval_key: "SURROGATE-APPROVAL-01" }), headers: {} };
    case "/uapi/domestic-stock/v1/trading/inquire-balance":
      return {
        status: 200,
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output1: [{ pdno: "005930", hldg_qty: "10", ord_psbl_qty: "10", pchs_avg_pric: "70000", prpr: "71000", evlu_pfls_amt: "10000", loan_amt: "0" }],
          output2: [{ pchs_amt_smtl_amt: "700000", evlu_amt_smtl_amt: "710000", evlu_pfls_smtl_amt: "10000", nass_amt: "12710000", dnca_tot_amt: "12000000", nxdy_excc_amt: "12000000", prvs_rcdl_excc_amt: "12000000", tot_loan_amt: "0" }],
          ctx_area_fk100: "",
          ctx_area_nk100: "",
        }),
        headers: { tr_cont: "D", tr_id: "TTTC8434R" },
      };
    case "/uapi/domestic-stock/v1/trading/inquire-psbl-rvsecncl":
      return { status: 200, body: JSON.stringify({ rt_cd: "0", msg_cd: "KIOK0510", msg1: "정상", output: [], ctx_area_fk100: "", ctx_area_nk100: "" }), headers: {} };
    case "/uapi/domestic-stock/v1/trading/inquire-psbl-order":
      return {
        status: 200,
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output: { ord_psbl_cash: "10000000", nrcvb_buy_amt: "10000000", nrcvb_buy_qty: "140", max_buy_amt: "10000000", max_buy_qty: "140" },
        }),
        headers: {},
      };
    case "/uapi/domestic-stock/v1/trading/inquire-credit-psamount":
      return {
        status: 200,
        body: JSON.stringify({
          rt_cd: "0",
          msg_cd: "KIOK0510",
          msg1: "정상",
          output: { ord_psbl_cash: "10000000", max_buy_amt: "22000000", max_buy_qty: "300" },
        }),
        headers: {},
      };
    case "/uapi/domestic-stock/v1/trading/order-credit":
      return {
        status: 200,
        body: JSON.stringify({ rt_cd: "0", msg_cd: "APBK0013", msg1: "정상", output: { ODNO: "0000902" } }),
        headers: {},
      };
    case "/uapi/domestic-stock/v1/trading/inquire-daily-ccld":
      return { status: 200, body: JSON.stringify({ rt_cd: "0", msg_cd: "KIOK0510", msg1: "정상", output1: [], ctx_area_fk100: "", ctx_area_nk100: "" }), headers: {} };
    default:
      return { status: 404, body: JSON.stringify({ rt_cd: "1", msg_cd: "404", msg1: "not found" }), headers: {} };
  }
}

interface BridgeHandle {
  readonly port: number;
  readonly ticket: string;
  readonly realRust: boolean;
  readonly upstream: SyntheticKisUpstream | null;
  readonly logs: () => string;
  stop(): Promise<void>;
}

async function startKisBridgeForTest(): Promise<BridgeHandle> {
  const hasRealBinary = existsSync(DESKTOP_BIN);
  if (!hasRealBinary) {
    if (process.env.VALLY_REQUIRE_REAL_KIS_BRIDGE === "1") {
      throw new Error(`실제 한투 다리 실행 파일이 없습니다: ${DESKTOP_BIN}`);
    }
    const fallback = await SyntheticKisBridge.start(VAULT_ORIGIN);
    return {
      port: fallback.port,
      ticket: fallback.ticket,
      realRust: false,
      upstream: null,
      logs: () => "",
      stop: () => fallback.stop(),
    };
  }

  const upstream = await SyntheticKisUpstream.start();
  let stderrText = "";
  const child: ChildProcess = spawn(DESKTOP_BIN, [], {
    env: {
      ...process.env,
      TIKK_DESKTOP_BRIDGE_ONLY: "1",
      TIKK_DESKTOP_VAULT_URL: VAULT_ORIGIN,
      TIKK_DESKTOP_KIS_REAL_REST_URL: upstream.restUrl,
      TIKK_DESKTOP_KIS_REAL_WS_URL: upstream.wsUrl,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });

  const info = await new Promise<{ port: number; ticket: string }>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const nl = buffer.indexOf("\n");
      if (nl === -1) return;
      cleanup();
      try {
        resolve(JSON.parse(buffer.slice(0, nl)) as { port: number; ticket: string });
      } catch (error) {
        reject(error);
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`한투 다리 프로세스가 조기 종료했습니다 (code=${code}): ${stderrText}`));
    };
    const cleanup = () => {
      child.stdout?.off("data", onData);
      child.off("exit", onExit);
    };
    child.stdout?.on("data", onData);
    child.on("exit", onExit);
  });

  return {
    port: info.port,
    ticket: info.ticket,
    realRust: true,
    upstream,
    logs: () => stderrText,
    stop: async () => {
      child.stdin?.end();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 3_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await upstream.stop();
    },
  };
}

interface RecordedVaultRequest {
  readonly pathname: string;
  readonly userAgent: string;
  readonly csp: string;
}

const SURROGATE_HOST_HTML = (vaultUrl: string) => `<!doctype html>
<html>
<head><meta charset="utf-8"><title>tikk-desktop-surrogate</title></head>
<body>
<script>
(() => {
  const vaultOrigin = new URL(${JSON.stringify(vaultUrl)}).origin;
  const state = {
    frameReplies: [],
    portReplies: [],
    cspViolations: [],
    enginePort: null,
    readyCount: 0,
  };
  window.__surrogate = state;
  window.addEventListener("securitypolicyviolation", (event) => {
    state.cspViolations.push({ directive: event.violatedDirective, blocked: event.blockedURI });
  });
  window.addEventListener("message", (event) => {
    if (event.origin !== vaultOrigin) return;
    state.frameReplies.push(event.data);
    if (event.data && event.data.type === "engine_port" && event.ports[0]) {
      const port = event.ports[0];
      state.enginePort = port;
      port.onmessage = (portEvent) => {
        state.portReplies.push(portEvent.data);
        if (portEvent.data && portEvent.data.type === "ready") state.readyCount += 1;
      };
      port.start();
    }
  });
  const iframe = document.createElement("iframe");
  iframe.id = "vault";
  iframe.title = "대리 검증 금고";
  iframe.src = ${JSON.stringify(vaultUrl)};
  iframe.style.width = "640px";
  iframe.style.height = "640px";
  document.body.append(iframe);
})();
</script>
</body>
</html>`;

async function installSurrogateSite(
  context: BrowserContext,
  options: { readonly bridge: BridgeHandle; readonly vaultPath: "/app/vault.html" | "/vault.html" },
): Promise<{ readonly vaultRequests: RecordedVaultRequest[] }> {
  const vaultRequests: RecordedVaultRequest[] = [];
  const vaultUrl = `${VAULT_ORIGIN}${options.vaultPath}`;

  await context.route(`http://127.0.0.1:${options.bridge.port}/**`, (route) => route.continue());
  await context.routeWebSocket((url) => url.href.startsWith(`ws://127.0.0.1:${options.bridge.port}/`), (ws) => {
    ws.connectToServer();
  });

  await context.route(`${HTTPS_APP_ORIGIN}/**`, async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: SURROGATE_HOST_HTML(vaultUrl),
      });
    }
    if (url.pathname === "/v1/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true", vary: "Origin" },
        body: JSON.stringify({ account: "surrogate-account-1", provider: "google", createdAt: 1, deviceKeyBound: true }),
      });
    }
    if (url.pathname === "/v1/orders/ledger") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true" },
        body: JSON.stringify({ version: 1, open: [], claimed: [], results: [] }),
      });
    }
    if (url.pathname === "/v1/accumulate/runs") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": VAULT_ORIGIN, "access-control-allow-credentials": "true" },
        body: JSON.stringify([]),
      });
    }
    return route.fulfill({ status: 404, body: "not found" });
  });

  await context.route(`${VAULT_ORIGIN}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const userAgent = req.headers()["user-agent"] ?? "";
    const isAppPath = url.pathname.startsWith("/app/");
    if (isAppPath && !DESKTOP_UA_PATTERN.test(userAgent)) {
      return route.fulfill({ status: 404, body: "desktop ua required" });
    }
    const pathname = isAppPath ? url.pathname.slice("/app".length) : url.pathname;
    const variant = isAppPath ? "app" : "web";
    const cacheHeaders: Record<string, string> = isAppPath ? { "cache-control": "private", vary: "User-Agent" } : {};
    if (pathname === "/vault-config.json") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: cacheHeaders,
        body: JSON.stringify({ direct: true, appOrigin: HTTPS_APP_ORIGIN }),
      });
    }
    const file = path.resolve(STATIC_DIR, `.${pathname}`);
    if (!file.startsWith(`${STATIC_DIR}${path.sep}`) || !(pathname === "/vault.html" || pathname.startsWith("/assets/"))) {
      return route.fulfill({ status: 404 });
    }
    const csp =
      pathname === "/vault.html"
        ? vaultContentSecurityPolicy(HTTPS_APP_ORIGIN, null, undefined, variant)
        : vaultWorkerContentSecurityPolicy(HTTPS_APP_ORIGIN, undefined, variant);
    vaultRequests.push({ pathname: url.pathname, userAgent, csp });
    const headers: Record<string, string> =
      pathname === "/vault.html"
        ? { ...cacheHeaders, "content-security-policy": csp, "origin-agent-cluster": "?1" }
        : { ...cacheHeaders, "content-security-policy": csp };
    return route.fulfill({
      status: 200,
      contentType: MIME_TYPES[path.extname(file)] ?? "application/octet-stream",
      headers,
      body: await readFile(file),
    });
  });

  return { vaultRequests };
}

async function waitVaultReady(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (window as unknown as { __surrogate?: { frameReplies: { type?: string }[] } }).__surrogate;
        return state?.frameReplies.some((reply) => reply.type === "ready") ?? false;
      }),
    )
    .toBe(true);
}

async function postVault(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate(
    ({ origin, body }) => {
      const iframe = document.getElementById("vault") as HTMLIFrameElement | null;
      iframe?.contentWindow?.postMessage(body, origin);
    },
    { origin: VAULT_ORIGIN, body: message },
  );
}

async function postEnginePort(page: Page, message: Record<string, unknown>): Promise<void> {
  await page.evaluate((body) => {
    const port = (window as unknown as { __surrogate?: { enginePort: MessagePort | null } }).__surrogate?.enginePort;
    if (!port) throw new Error("enginePort not attached");
    port.postMessage(body);
  }, message);
}

async function waitEngineReady(page: Page, minReadyCount = 1): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __surrogate?: { readyCount: number } }).__surrogate?.readyCount ?? 0),
    )
    .toBeGreaterThanOrEqual(minReadyCount);
}

async function saveKisKeyInVault(page: Page, key: typeof KIS_KEY_PRIMARY): Promise<void> {
  const frame = page.frameLocator('iframe[title="대리 검증 금고"]');
  await frame.getByLabel("증권사").selectOption("kis");
  await frame.getByRole("textbox", { name: "키 이름" }).fill(key.label);
  await frame.getByRole("textbox", { name: "앱키" }).fill(key.appKey);
  await frame.getByLabel("시크릿").fill(key.appSecret);
  await frame.getByRole("textbox", { name: "계좌번호" }).fill(key.accountNo);
  await frame.getByRole("textbox", { name: "HTS ID" }).fill(key.htsId);
  await frame.getByRole("button", { name: "키 저장" }).click();
  await expect(frame.getByText(`한국투자 · ${key.label}`)).toBeVisible();
}

const test = base.extend<{ kisBridge: BridgeHandle }>({
  kisBridge: async ({}, use) => {
    const bridge = await startKisBridgeForTest();
    await use(bridge);
    await bridge.stop();
  },
});

test.use({
  userAgent: DESKTOP_UA,
  launchOptions: {
    chromiumSandbox: true,
    args: ["--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksForWorkers"],
  },
});

test("W1 리눅스 대리: TikkDesktop UA·/app/vault.html·앱 CSP에서 SharedWorker·WASM·IndexedDB·Web Lock·BroadcastChannel과 새로고침 20/20 ready를 확인한다", async ({
  page,
  context,
  kisBridge,
}) => {
  const { vaultRequests } = await installSurrogateSite(context, { bridge: kisBridge, vaultPath: "/app/vault.html" });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto(`${HTTPS_APP_ORIGIN}/`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  expect(await page.evaluate(() => navigator.userAgent)).toContain(`TikkDesktop/${DESKTOP_VERSION}`);
  await waitVaultReady(page);

  await saveKisKeyInVault(page, KIS_KEY_PRIMARY);
  await postVault(page, { type: "shell_bridge", id: 1, port: kisBridge.port, ticket: kisBridge.ticket });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const replies = (window as unknown as { __surrogate?: { frameReplies: { type?: string; id?: number }[] } }).__surrogate?.frameReplies ?? [];
        return replies.some((reply) => reply.type === "result" && reply.id === 1);
      }),
    )
    .toBe(true);
  await postVault(page, { type: "engine_hello", id: 2, version: ENGINE_VERSION, place: "app" });
  await waitEngineReady(page, 1);

  const vaultDocReq = vaultRequests.find((req) => req.pathname === "/app/vault.html");
  const workerReq = vaultRequests.find((req) => req.pathname.startsWith("/app/assets/") && req.pathname.endsWith(".js"));
  const engineWasmReq = vaultRequests.find((req) => req.pathname.includes("engine_bg") && req.pathname.endsWith(".wasm"));
  expect(vaultDocReq?.userAgent).toMatch(DESKTOP_UA_PATTERN);
  expect(vaultDocReq?.csp).toContain("http://127.0.0.1:* ws://127.0.0.1:*");
  expect(workerReq?.userAgent).toMatch(DESKTOP_UA_PATTERN);
  expect(workerReq?.csp).toContain("http://127.0.0.1:* ws://127.0.0.1:*");
  expect(engineWasmReq).toBeDefined();

  await expect.poll(() => vaultRequests.some((req) => req.pathname.includes("accumulate_bg") && req.pathname.endsWith(".wasm"))).toBe(true);

  const vaultFrame = page.frames().find((frame) => frame.url().startsWith(`${VAULT_ORIGIN}/app/vault.html`))!;
  const idbKeys = await vaultFrame.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const opening = indexedDB.open("tikk-vault");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const req = opening.result.transaction("vault", "readonly").objectStore("vault").getAllKeys();
          req.onerror = () => reject(req.error);
          req.onsuccess = () => resolve(req.result.map(String));
        };
      }),
  );
  expect(idbKeys.sort()).toEqual(["keys", "wrap"]);

  const heldLocks = await vaultFrame.evaluate(async () => {
    const snapshot = await navigator.locks.query();
    return (snapshot.held ?? []).map((lock) => lock.name ?? "");
  });
  expect(heldLocks).toContain("tikk-engine");
  expect(heldLocks.some((name) => name.startsWith("tikk-engine-tab:"))).toBe(true);

  await saveKisKeyInVault(page, KIS_KEY_SECOND);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const replies = (window as unknown as { __surrogate?: { portReplies: { type?: string; keys?: unknown[] }[] } }).__surrogate?.portReplies ?? [];
        const latest = [...replies].reverse().find((reply) => reply.type === "keys");
        return latest?.keys?.length ?? 0;
      }),
    )
    .toBe(2);

  let readyAfterReloads = 0;
  for (let round = 1; round <= 20; round += 1) {
    await page.reload();
    await waitVaultReady(page);
    await postVault(page, { type: "shell_bridge", id: 100 + round, port: kisBridge.port, ticket: kisBridge.ticket });
    await postVault(page, { type: "engine_hello", id: 200 + round, version: ENGINE_VERSION, place: "app" });
    await waitEngineReady(page, 1);
    const keyCount = await page.evaluate(() => {
      const replies = (window as unknown as { __surrogate?: { portReplies: { type?: string; keys?: unknown[] }[] } }).__surrogate?.portReplies ?? [];
      const latest = [...replies].reverse().find((reply) => reply.type === "keys");
      return latest?.keys?.length ?? 0;
    });
    expect(keyCount).toBe(2);
    readyAfterReloads += 1;
  }
  expect(readyAfterReloads).toBe(20);
  expect(await page.evaluate(() => (window as unknown as { __surrogate?: { cspViolations: unknown[] } }).__surrogate?.cspViolations ?? [])).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("W3 리눅스 대리: https 페이지의 금고 iframe·SharedWorker에서 실제 한투 루프백 다리(합성 상류)로 권한 창 없이 REST fetch와 WS가 닿는다", async ({
  page,
  context,
  kisBridge,
}) => {
  await installSurrogateSite(context, { bridge: kisBridge, vaultPath: "/app/vault.html" });
  const dialogs: string[] = [];
  const pageErrors: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto(`${HTTPS_APP_ORIGIN}/`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  await waitVaultReady(page);

  const vaultFrame = page.frames().find((frame) => frame.url().startsWith(`${VAULT_ORIGIN}/app/vault.html`))!;
  const iframeProbe = await vaultFrame.evaluate(
    async ({ port, ticket, appKey, appSecret }) => {
      const res = await fetch(`http://127.0.0.1:${port}/kis/real/rest/uapi/domestic-stock/v1/trading/inquire-balance`, {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: {
          "x-tikk-bridge-ticket": ticket,
          appkey: appKey,
          appsecret: appSecret,
          tr_id: "TTTC8434R",
        },
      });
      const json = (await res.json()) as { rt_cd?: string };
      const wsResult = await new Promise<{ opened: boolean; protocol: string; received: string }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/kis/real/ws`, [`tikk-bridge.${ticket}`]);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error("iframe ws timeout"));
        }, 10_000);
        ws.onopen = () => {
          ws.send(JSON.stringify({ header: { approval_key: "SURROGATE", custtype: "P", tr_type: "1" }, body: { input: { tr_id: "H0STCNI0", tr_key: "surrogate01" } } }));
        };
        ws.onmessage = (event) => {
          clearTimeout(timer);
          const text = String(event.data);
          ws.close();
          resolve({ opened: true, protocol: ws.protocol, received: text });
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error("iframe ws error"));
        };
      });
      return { status: res.status, rtCd: json.rt_cd ?? "", trCont: res.headers.get("tr_cont") ?? "", ws: wsResult };
    },
    { port: kisBridge.port, ticket: kisBridge.ticket, appKey: KIS_KEY_PRIMARY.appKey, appSecret: KIS_KEY_PRIMARY.appSecret },
  );
  expect(iframeProbe.status).toBe(200);
  expect(iframeProbe.rtCd).toBe("0");
  expect(iframeProbe.ws.opened).toBe(true);
  expect(iframeProbe.ws.protocol).toBe(`tikk-bridge.${kisBridge.ticket}`);
  expect(iframeProbe.ws.received).toContain("OPSP0000");

  await saveKisKeyInVault(page, KIS_KEY_PRIMARY);
  await postVault(page, { type: "shell_bridge", id: 1, port: kisBridge.port, ticket: kisBridge.ticket });
  await postVault(page, { type: "engine_hello", id: 2, version: ENGINE_VERSION, place: "app" });
  await waitEngineReady(page, 1);

  await expect
    .poll(() =>
      page.evaluate(() => {
        const replies = (window as unknown as { __surrogate?: { portReplies: { type?: string; event?: { type?: string; view?: { type?: string } } }[] } })
          .__surrogate?.portReplies ?? [];
        return replies.some((reply) => reply.type === "event" && reply.event?.type === "key" && reply.event.view?.type === "ready");
      }),
    )
    .toBe(true);

  await postEnginePort(page, {
    type: "query",
    id: 50,
    target: { broker: "kis", brokerAccount: KIS_KEY_PRIMARY.accountNo },
    query: { type: "balance" },
  });

  await expect
    .poll(() =>
      page.evaluate(() => {
        const replies = (window as unknown as { __surrogate?: { portReplies: { type?: string; id?: number; outcome?: { status?: string; reply?: { type?: string; balance?: { evaluationWon?: number } } } }[] } })
          .__surrogate?.portReplies ?? [];
        const matched = replies.find((reply) => reply.type === "query_result" && reply.id === 50);
        return matched?.outcome?.status === "ok" ? matched.outcome.reply?.balance?.evaluationWon ?? null : null;
      }),
    )
    .toBe(710_000);

  if (kisBridge.realRust && kisBridge.upstream) {
    expect(iframeProbe.trCont).toBe("D");
    const upstreamPaths = kisBridge.upstream.restHits.map((hit) => hit.path);
    expect(upstreamPaths).toEqual(expect.arrayContaining(["/oauth2/tokenP", "/oauth2/Approval", "/uapi/domestic-stock/v1/trading/inquire-balance"]));
    for (const hit of kisBridge.upstream.restHits) {
      expect(hit.headers["x-tikk-bridge-ticket"]).toBeUndefined();
      expect(hit.headers.origin).toBeUndefined();
    }
    await expect.poll(() => kisBridge.upstream!.sockets.length).toBeGreaterThanOrEqual(2);
    const logs = kisBridge.logs();
    expect(logs).toContain("[kis-bridge] rest real /oauth2/ status=200 ");
    expect(logs).toContain("[kis-bridge] rest real /uapi/ status=200 ");
    expect(logs).toContain("[kis-bridge] ws real open ");
    expect(logs).not.toContain(KIS_KEY_PRIMARY.appKey);
    expect(logs).not.toContain(KIS_KEY_PRIMARY.appSecret);
    expect(logs).not.toContain(kisBridge.ticket);
  }

  expect(dialogs).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __surrogate?: { cspViolations: unknown[] } }).__surrogate?.cspViolations ?? [])).toEqual([]);
});

test("웹 모드(/vault.html)에서는 accumulate_bg.wasm을 내려받지 않는다", async ({ page, context, kisBridge }) => {
  const { vaultRequests } = await installSurrogateSite(context, { bridge: kisBridge, vaultPath: "/vault.html" });
  await page.goto(`${HTTPS_APP_ORIGIN}/`);
  await waitVaultReady(page);
  await postVault(page, { type: "engine_hello", id: 1, version: ENGINE_VERSION });
  await waitEngineReady(page, 1);

  expect(vaultRequests.some((req) => req.pathname.includes("engine_bg") && req.pathname.endsWith(".wasm"))).toBe(true);
  expect(vaultRequests.some((req) => req.pathname.includes("accumulate_bg") && req.pathname.endsWith(".wasm"))).toBe(false);
});
