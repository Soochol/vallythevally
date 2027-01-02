// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { retryable, useLoaded } from "./useLoaded";

it("실패한 불러오기는 담아 두지 않아 다시 시도하면 성공한다", async () => {
  const fetch = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error("끊김")).mockResolvedValue("언어");
  const load = retryable(fetch);
  const { result } = renderHook(() => useLoaded(load));
  await act(async () => {});
  expect(result.current).toMatchObject({ value: null, failed: true });
  await act(async () => result.current.retry());
  expect(result.current).toMatchObject({ value: "언어", failed: false });
  await load();
  expect(fetch).toHaveBeenCalledTimes(2);
});
