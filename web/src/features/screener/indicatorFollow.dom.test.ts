// @vitest-environment happy-dom
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { Screens } from "../../api/generated/Screens";
import { screensQuery } from "../../api/screener";
import type { CustomCondition } from "../../lib/customCondition";
import { useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { useIndicatorFollow } from "../../stores/indicatorFollow";
import { useSelectionStore, visibleToasts } from "../../stores/selection";
import * as script from "../../wasm/script/script.js";
import { indicatorFollowFor, screenEditingFor } from "./useScreenEditing";

beforeAll(async () => {
  const { default: inlined } = await import("../../wasm/script/script_bg.wasm?url&inline");
  script.initSync({ module: Uint8Array.from(atob(inlined.slice(inlined.indexOf(",") + 1)), (char) => char.charCodeAt(0)) });
});

const SOURCE = "signal = close > open\nother = close < open";
const RENAMED = "picked = close > open\nother = close < open";
const RENAMED_AGAIN = "chosen = close > open\nother = close < open";
const GIVE_UP_AFTER = 10;

const entryOf = (id: string, source: string): LibraryEntry => {
  const read = script.analyzeIndicator(source);
  if (!read.ok) throw new Error(read.diagnostics[0]!.message);
  return { id, name: id, source, look: { place: null, plots: [] }, revision: 1, definition: { name: id, source, ...read.indicator } };
};

const conditionOf = (indicatorId: string, name: string, recentBars = 1): CustomCondition => ({ kind: "custom_indicator", period: "D", recentBars, indicatorId, output: { from: "variable", name }, test: { kind: "holds" } });
const screenOf = (...conditions: CustomCondition[]): Screen => ({ id: "s", name: "조건식", markets: [], exclude: [], conditions });
const outputs = (screen: Screen) => screen.conditions.map((condition) => `${(condition as CustomCondition).output.name}:${(condition as CustomCondition).recentBars}`);

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refusal = (code: string, status: number) => reply({ error: { code, message: code } }, status);
const followed = () => vi.waitFor(() => expect(useIndicatorFollow.getState().pending).toEqual({}));
const publish = async (client: QueryClient, list: Screens) => {
  const delivered = new Promise<void>((resolve) => {
    const stop = client.getQueryCache().subscribe(() => {
      stop();
      resolve();
    });
  });
  client.setQueryData(screensQuery.queryKey, list);
  await delivered;
};

let sent: Screens[];
let answer: (body: Screens) => Response;
let latest: Screens;

beforeEach(() => {
  sent = [];
  useSelectionStore.setState(useSelectionStore.getInitialState());
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (init?.method !== "PUT") return reply(latest);
    const body = JSON.parse(String(init.body)) as Screens;
    sent.push(body);
    return sent.length > GIVE_UP_AFTER ? reply(body) : answer(body);
  }));
});

afterEach(() => vi.unstubAllGlobals());

async function opened(id: string, screen: Screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  latest = { revision: 1, screens: [screen] };
  client.setQueryData(screensQuery.queryKey, latest);
  useCustomIndicators.setState({ status: "ready", entries: [entryOf(id, SOURCE)] });
  screenEditingFor(client);
  await indicatorFollowFor(client);
  return client;
}

const recode = (id: string, source: string) => useCustomIndicators.setState({ status: "ready", entries: [entryOf(id, source)] });
const toasts = () => visibleToasts(useSelectionStore.getState()).map((toast) => toast.text);

describe("이름을 따라 고친 조건식 저장이 실패하면", () => {
  it.each([
    ["저장이 거절되면", () => refusal("internal", 500), 1],
    ["목록이 계속 바뀌면", () => refusal("stale_revision", 409), 2],
  ])("%s 한 번 알리고 코드나 목록이 바뀔 때까지 다시 보내지 않는다", async (_, refuse, requests) => {
    const id = `follow-${requests}`;
    const client = await opened(id, screenOf(conditionOf(id, "signal")));
    answer = refuse;
    recode(id, RENAMED);
    await followed();
    await publish(client, { ...latest });
    useCustomIndicators.setState((state) => ({ entries: [...state.entries] }));
    await followed();
    expect([sent.length, toasts()]).toEqual([requests, ["지표를 따라 조건식을 고쳐 저장하지 못했습니다"]]);
    expect(useIndicatorFollow.getState().notes[id]).toBeUndefined();

    latest = { revision: 2, screens: [screenOf(conditionOf(id, "signal"))] };
    await publish(client, latest);
    await followed();
    expect(sent.length).toBe(requests * 2);

    recode(id, RENAMED_AGAIN);
    await followed();
    expect(sent.length).toBe(requests * 3);
  });
});

describe("충돌 뒤에 바꿔 고를 때", () => {
  const broken = (id: string) => conditionOf(id, "gone", 5);
  const kept = (id: string) => conditionOf(id, "other", 2);

  async function replaced(id: string, moved: readonly CustomCondition[]) {
    const client = await opened(id, screenOf(broken(id), kept(id)));
    answer = (body) => {
      if (sent.length > 1) return reply(body);
      latest = { revision: 2, screens: [screenOf(...moved)] };
      return refusal("stale_revision", 409);
    };
    (await indicatorFollowFor(client)).replace("s", 0, { kind: "output" }, "variable:signal");
    await followed();
    return client.getQueryData(screensQuery.queryKey)!.screens[0]!;
  }

  it("자리가 바뀌어도 처음 고른 조건을 내용으로 찾아 고친다", async () => {
    const screen = await replaced("moved", [kept("moved"), broken("moved")]);
    expect(outputs(screen)).toEqual(["other:2", "signal:5"]);
    expect(toasts()).toEqual([]);
  });

  it("처음 고른 조건이 없어졌으면 아무것도 고치지 않고 알린다", async () => {
    const screen = await replaced("removed", [kept("removed")]);
    expect(outputs(screen)).toEqual(["other:2"]);
    expect([sent.length, toasts()]).toEqual([1, ["조건식이 그사이 바뀌어 고치지 않았습니다. 다시 골라 주세요"]]);
  });
});

describe("이름 없는 숫자 설정이 자리를 옮길 때", () => {
  const sourceOf = (...defaults: number[]) => `${defaults.map((value, at) => `v${at} = sma(close, param(${value}, 2, 90))`).join("\n")}\nsignal = close > v0\nother = close < open`;

  async function counting(id: string) {
    const client = await opened(id, screenOf({ ...conditionOf(id, "signal"), params: { "#0": 7 } }));
    answer = reply;
    recode(id, sourceOf(5));
    await followed();
    return () => client.getQueryData(screensQuery.queryKey)!.screens[0]!.conditions.map((condition) => (condition as CustomCondition).params);
  }

  it("저장하는 동안 코드가 또 바뀌어도 값이 설정을 따라간다", async () => {
    const saved = await counting("twice");
    recode("twice", sourceOf(9, 5));
    recode("twice", sourceOf(8, 9, 5));
    await followed();
    expect(saved()).toEqual([{ "#2": 7 }]);
  });

  it("저장이 실패한 뒤 코드가 바뀌면 처음 자리에서 다시 따라간다", async () => {
    const saved = await counting("retried");
    answer = (body) => (sent.length > 1 ? reply(body) : refusal("internal", 500));
    recode("retried", sourceOf(9, 5));
    await followed();
    expect(saved()).toEqual([{ "#0": 7 }]);
    recode("retried", sourceOf(8, 9, 5));
    await followed();
    expect(saved()).toEqual([{ "#2": 7 }]);
  });
});
