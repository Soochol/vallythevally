/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { chunkReport, type FirstLoadBudget } from "./dev/chunkReport.ts";
import { fakeApi } from "./dev/fakeApi.ts";

const FIRST_LOAD_BUDGETS: readonly FirstLoadBudget[] = [{ entry: "main", maxGzipKb: 835 }, { entry: "vault", maxGzipKb: 16 }];

const OUTSIDE_APP_GROUP = /([\\/]vault\.html$|[\\/]index\.html$|[\\/]src[\\/]main\.tsx$|[\\/]src[\\/]vault[\\/]|[\\/]src[\\/]wasm[\\/](engine|accumulate)[\\/])/;
const VAULT_SHARED = /([\\/]src[\\/]vault[\\/](brokerKeys|bytes|protocol|sync|engine[\\/]kisBridge)\.ts$|[\\/]src[\\/]api[\\/]generated[\\/]brokerProfiles\.ts$|[\\/]src[\\/]lib[\\/](brokerGuides|keyShape|kiwoomPortal)\.ts$|[\\/]modulepreload-polyfill\.js$)/;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const useFakeApi = env.VITE_FAKE_API !== "0";
  const backend = env.VITE_API_TARGET || "http://127.0.0.1:8080";
  const chunkReportDir = process.env.VALLY_CHUNK_REPORT;
  return {
    plugins: [react(), tailwindcss(), useFakeApi ? fakeApi(env.VITE_FAKE_SCREENER) : null, chunkReportDir ? chunkReport(chunkReportDir, FIRST_LOAD_BUDGETS) : null],
    build: {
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
    test: { environment: "node", include: ["src/**/*.test.{ts,tsx}", "dev/**/*.test.ts"], setupFiles: ["src/test/appApiSession.ts"], css: { include: [/\.css\?raw$/] } },
  };
});
