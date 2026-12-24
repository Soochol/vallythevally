// @vitest-environment happy-dom
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useHomeThemeBoard } from "./useHomeThemeBoard";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useAccountStore.setState(useAccountStore.getInitialState(), true);
});

test("홈의 테마 보드는 공개 모드에서 장중에도 처음 한 번만 받는다", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-27T10:00:00+09:00"));
  const fetched = vi.fn(async () => Response.json({ revision: 0, order: "rate", asOf: null, source: "kiwoom", catalog: null, themes: [] }));
  vi.stubGlobal("fetch", fetched);
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useAccountStore.setState({ status: { state: "signed_out" } as never });
  const client = new QueryClient();
  const view = renderHook(() => useHomeThemeBoard(true), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) });

  await vi.advanceTimersByTimeAsync(60_000);
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await vi.advanceTimersByTimeAsync(0);

  expect(fetched).toHaveBeenCalledTimes(1);
  view.unmount();
  client.clear();
});
