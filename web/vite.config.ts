/// <reference types="vitest/config" />
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { chunkReport, type FirstLoadBudget } from "./dev/chunkReport.ts";
import { fakeApi } from "./dev/fakeApi.ts";
import { slowModules } from "./dev/slowModules.ts";

const FIRST_LOAD_BUDGETS: readonly FirstLoadBudget[] = [{ entry: "main", maxGzipKb: 570 }, { entry: "vault", maxGzipKb: 17 }];

const OUTSIDE_APP_GROUP = /([\\/]vault\.html$|[\\/]index\.html$|[\\/]src[\\/]main\.tsx$|[\\/]src[\\/]vault[\\/]|[\\/]src[\\/]wasm[\\/]engine[\\/])/;
const VAULT_SHARED = /([\\/]src[\\/]vault[\\/](brokerKeys|bytes|protocol|sync|engine[\\/](?:kisBridge|tossBridge))\.ts$|[\\/]src[\\/]api[\\/]generated[\\/]brokerProfiles\.ts$|[\\/]src[\\/]lib[\\/](brokerNames|keyShape)\.ts$|[\\/](?:modulepreload-polyfill|preload-helper)\.js$)/;

const CONFIG_DIR = dirname(fileURLToPath(import.meta.url));

function readWorkspaceVersion(): string {
  try {
    const cargo = readFileSync(resolve(CONFIG_DIR, "../Cargo.toml"), "utf8");
    const match = /^\s*version\s*=\s*"([^"]+)"/m.exec(cargo);
    if (match?.[1]) return match[1];
  } catch {
    return "0.1.0";
  }
  return "0.1.0";
}
const ISOLATED_TEST_PATTERN = /\bvi\.(?:do)?(?:mock|unmock|Mock|Unmock)\(|\bvi\.resetModules\(/;
const HAPPY_DOM_PATTERN = /@vitest-environment\s+happy-dom\b/;

interface TestProjectFiles {
  readonly node: string[];
  readonly dom: string[];
  readonly isolated: string[];
}

function classifyTestFiles(rootDir: string): TestProjectFiles {
  const groups: TestProjectFiles = { node: [], dom: [], isolated: [] };
  const visit = (relativeDir: string, allowTsx: boolean): void => {
    const dirPath = resolve(rootDir, relativeDir);
    if (!existsSync(dirPath)) return;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      const relativePath = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        visit(relativePath, allowTsx);
        continue;
      }
      if (!(allowTsx ? /\.test\.tsx?$/ : /\.test\.ts$/).test(entry.name)) continue;
      const source = readFileSync(resolve(rootDir, relativePath), "utf8");
      if (ISOLATED_TEST_PATTERN.test(source)) groups.isolated.push(relativePath);
      else if (HAPPY_DOM_PATTERN.test(source)) groups.dom.push(relativePath);
      else groups.node.push(relativePath);
    }
  };
  visit("src", true);
  visit("dev", false);
  return groups;
}

function buildTestConfig() {
  const shared = { setupFiles: ["dev/networkGuard.ts", "src/test/appApiSession.ts"], css: { include: [/\.css\?raw$/] } };
  if (!process.env.VITEST) {
    return { environment: "node", include: ["src/**/*.test.{ts,tsx}", "dev/**/*.test.ts"], ...shared };
  }
  const groups = classifyTestFiles(CONFIG_DIR);
  return {
    projects: [
      { extends: true, test: { ...shared, name: "node", environment: "node", isolate: false, include: groups.node } },
      { extends: true, test: { ...shared, setupFiles: ["dev/networkGuard.ts", "src/test/domAfterAll.ts", "src/test/appApiSession.ts"], name: "dom", environment: "happy-dom", isolate: false, include: groups.dom } },
      { extends: true, test: { ...shared, setupFiles: [...shared.setupFiles, "src/test/firstReadLimit.ts"], name: "isolated", environment: "node", isolate: true, include: groups.isolated } },
    ].filter((project) => project.test.include.length > 0),
  };
}

const versionFile = (version: string): Plugin => ({
  name: "vally-version-file",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ version }) });
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const useFakeApi = env.VITE_FAKE_API !== "0";
  const backend = env.VITE_API_TARGET || "http://127.0.0.1:8080";
  const chunkReportDir = process.env.VALLY_CHUNK_REPORT;
  const appVersion =
    process.env.VALLY_APP_VERSION?.trim() ||
    env.VITE_APP_VERSION?.trim() ||
    readWorkspaceVersion();
  return {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    resolve: process.env.VITEST
      ? { alias: [{ find: /^zustand$/, replacement: resolve(CONFIG_DIR, "src/test/zustandTracker.ts") }] }
      : undefined,
    plugins: [react(), tailwindcss(), versionFile(appVersion), useFakeApi ? fakeApi(env.VITE_FAKE_SCREENER) : null, chunkReportDir ? chunkReport(chunkReportDir, FIRST_LOAD_BUDGETS) : null, process.env.VITEST ? slowModules(process.env.VALLY_UNIT_MODULE_DELAY_MS) : null],
    build: {
      sourcemap: process.env.VALLY_E2E_SOURCEMAP === "1",
      rolldownOptions: {
        input: { main: "index.html", vault: "vault.html" },
        output: {
          codeSplitting: {
            groups: [
              { name: "vendor", test: /[\\/]node_modules[\\/]/, tags: ["$initial"], priority: 30 },
              { name: "vault-shared", test: VAULT_SHARED, tags: ["$initial"], priority: 20 },
              { name: "app", test: (id) => !OUTSIDE_APP_GROUP.test(id) && !VAULT_SHARED.test(id), tags: ["$initial"], priority: 10 },
            ],
          },
        },
      },
    },
    server: {
      host: "127.0.0.1",
      proxy: useFakeApi
        ? undefined
        : {
            "/api": {
              target: backend,
              ws: true,
              changeOrigin: true,
              configure: (proxy) => {
                const asBackendOrigin = (proxyReq: { getHeader(name: string): unknown; setHeader(name: string, value: string): void }) => {
                  if (proxyReq.getHeader("origin") !== undefined) proxyReq.setHeader("origin", backend);
                };
                proxy.on("proxyReq", asBackendOrigin);
                proxy.on("proxyReqWs", asBackendOrigin);
              },
            },
          },
    },
    test: buildTestConfig(),
  };
});
