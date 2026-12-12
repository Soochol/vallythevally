import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { ApiRequestError, getJson } from "./http";
import { marketFlowQuery } from "../session/marketOverview";
import { screenerCommands, screenerStatusQuery } from "./screener";

const RAW = "저장소를 열지 못했습니다: /run/user/1000/vally/screener-query.sock";
const SHOWN = "저장소를 열지 못했습니다";
const failure = { code: "internal", message: RAW, reason: null, retryAt: null, manualActionRequired: false };

const answer = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

test("오류 응답의 문장은 내부 경로 없이 던진다", async () => {
  answer({ error: failure }, 500);
  await expect(getJson("/api/screens")).rejects.toMatchObject({ message: SHOWN });
});

test("클라이언트가 만든 오류도 같은 경계를 지난다", () => {
  expect(new ApiRequestError("internal", RAW).message).toBe(SHOWN);
});

test("스크리너 갱신 오류 본문은 조회와 명령 응답 모두에서 거른다", async () => {
  answer({ update: { error: failure }, writer: null });
  const client = new QueryClient();
  const queried = await client.fetchQuery(screenerStatusQuery(1000));
  expect(queried.update?.error?.message).toBe(SHOWN);
  client.clear();
  await screenerCommands(client).start(false);
  expect(client.getQueryData(screenerStatusQuery(1000).queryKey)?.update?.error?.message).toBe(SHOWN);
  client.clear();
});

test("시장 개요의 실패한 부분은 깊이에 상관없이 거른다", async () => {
  const failed = { status: "failed", error: failure };
  answer({ futures: failed, cards: [{ investors: failed, program: { status: "ok", value: 1 } }] });
  const client = new QueryClient();
  const card = await client.fetchQuery(marketFlowQuery("kospi", "5"));
  expect(card).toMatchObject({
    futures: { error: { message: SHOWN } },
    cards: [{ investors: { error: { message: SHOWN } }, program: { status: "ok", value: 1 } }],
  });
  client.clear();
});
