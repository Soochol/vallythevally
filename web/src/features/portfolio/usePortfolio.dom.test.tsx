// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";

resetDomAfterEach();

const status = vi.fn();
const listeners = new Set<(view: { readonly link: string }) => void>();
let linkNow = "connecting";

vi.mock("../../gateway/start", () => ({
  gatewayRuntime: () => ({
    orders: { status },
    client: {
      watchLink: (listener: (view: { readonly link: string }) => void) => {
        listeners.add(listener);
        listener({ link: linkNow });
        return () => listeners.delete(listener);
      },
      watch: () => () => undefined,
    },
  }),
}));

import { usePortfolioAccounts } from "./usePortfolio";

test("게이트웨이 링크가 열리면 비어 있던 계좌 목록을 다시 읽는다", async () => {
  status.mockRejectedValueOnce(new Error("network")).mockResolvedValue({ state: "off", accountRef: null, accountTail: null, message: "", accounts: [] });
  const view = renderHook(() => usePortfolioAccounts());
  await act(async () => {
    await Promise.resolve();
  });
  expect(status).toHaveBeenCalledTimes(1);
  expect(view.result.current.phase).toBe("failed");

  await act(async () => {
    linkNow = "open";
    for (const listener of [...listeners]) listener({ link: "open" });
    await Promise.resolve();
  });
  expect(status).toHaveBeenCalledTimes(2);
  expect(view.result.current.phase).toBe("ready");
  view.unmount();
  expect(listeners.size).toBe(0);
});
