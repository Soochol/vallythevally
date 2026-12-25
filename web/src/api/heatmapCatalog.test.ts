import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { appApiSession } from "../session/apiSession";
import { useAccountStore } from "../stores/account";
import { HEATMAP_CATALOG_KEY, HEATMAP_CATALOG_PATH, publishCatalog } from "./heatmapCatalog";
import { installApiSession, resetApiSession } from "./http";
import { useServerModeStore } from "./serverMode";

const SHOWN = { version: 5, updatedAtMs: 1, themes: [] };
const LATEST = { version: 6, updatedAtMs: 2, themes: [] };

const screens: (string | null)[] = [];
let client: QueryClient;

function answerPublish(status: number, body: unknown) {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path !== HEATMAP_CATALOG_PATH) return Response.json({}, { status: 401 });
    screens.push(new Headers(init?.headers).get("x-vally-account"));
    return Response.json(body, { status });
  });
}

beforeEach(() => {
  screens.length = 0;
  client = new QueryClient();
  client.setQueryData(HEATMAP_CATALOG_KEY, SHOWN);
  installApiSession(appApiSession(async () => true));
  useServerModeStore.setState({ kind: "public" });
  useAccountStore.setState({ status: { state: "signed_out" }, screenAccount: "screen-account" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetApiSession();
  useServerModeStore.setState({ kind: "local" });
  useAccountStore.setState({ status: null, screenAccount: null });
});

describe("카탈로그 게시", () => {
  test("화면의 계정을 싣고 저장된 카탈로그를 돌려준다", async () => {
    answerPublish(200, LATEST);
    await expect(publishCatalog(client, 5, [])).resolves.toEqual({ ok: true, catalog: LATEST });
    expect(screens).toEqual(["screen-account"]);
    expect(client.getQueryData(HEATMAP_CATALOG_KEY)).toEqual(LATEST);
  });

  test("세션이 다른 계정으로 바뀌었으면 게시 충돌이 아니라 계정이 바뀐 것을 알린다", async () => {
    answerPublish(409, { code: "account_changed", message: "다른 계정으로 로그인되어 있습니다" });
    await expect(publishCatalog(client, 5, [])).rejects.toMatchObject({ message: "다른 계정으로 로그인되어 있습니다", serverCode: "account_changed" });
    expect(client.getQueryData(HEATMAP_CATALOG_KEY)).toEqual(SHOWN);
  });

  test("다른 곳에서 먼저 게시했으면 최신 카탈로그와 함께 충돌을 알린다", async () => {
    answerPublish(409, { code: "version_conflict", latest: LATEST });
    await expect(publishCatalog(client, 5, [])).resolves.toEqual({ ok: false, kind: "conflict", latest: LATEST });
    expect(client.getQueryData(HEATMAP_CATALOG_KEY)).toEqual(LATEST);
  });
});
