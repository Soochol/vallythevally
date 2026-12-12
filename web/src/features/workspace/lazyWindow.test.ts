import { expect, test, vi } from "vitest";
import { lazyWindow } from "./contents";

const Body = () => null;

test("미리 받기는 몇 번을 불러도 창 코드를 한 번만 받는다", async () => {
  const load = vi.fn(async () => ({ Body }));
  const content = lazyWindow(load, "Body");
  content.preload();
  content.preload();
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
});

test("받기에 실패하면 다음 미리 받기에서 다시 받는다", async () => {
  const load = vi.fn<() => Promise<{ Body: typeof Body }>>().mockRejectedValueOnce(new Error("네트워크")).mockResolvedValue({ Body });
  const content = lazyWindow(load, "Body");
  content.preload();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  content.preload();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});
